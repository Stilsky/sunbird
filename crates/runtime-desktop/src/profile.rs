//! Native User Profile `ReviewDB` integration (`phoenix.ui.addProfileTab`) for
//! Desktop Phoenix.
//!
//! Hooks Discord's GPUI profile popout footer renderer (`AnyElement` sret) to
//! insert a compact `User Reviews` card above the message input, and opens the
//! full Reviews modal when clicked.

use std::{
   collections::HashMap,
   ffi::c_void,
   ptr,
   sync::{
      LazyLock,
      OnceLock,
      RwLock,
      atomic::{
         AtomicUsize,
         Ordering,
      },
      mpsc,
   },
};

use crate::gpui::RcFnVtbl;

/// Snapshot of one registered `phoenix.ui.addProfileTab`.
#[derive(Clone, Debug)]
pub struct ProfileTabMeta {
   pub id:       u64,
   pub title:    String,
   pub priority: i32,
}

/// One inline clickable action (vote button, pager button, login, etc.).
#[derive(Clone, Debug)]
pub struct InlineAction {
   pub label:     String,
   pub color:     Option<u32>,
   pub action_id: Option<u64>,
}

/// One block rendered inline inside the User Profile modal.
#[derive(Clone, Debug)]
pub enum InlineBlock {
   Header {
      title: String,
   },
   Text {
      text:  String,
      color: Option<u32>,
   },
   Entry {
      avatar:   Option<String>,
      title:    String,
      subtitle: Option<String>,
      text:     String,
      side:     Vec<InlineAction>,
      more:     Option<u64>,
   },
   Buttons {
      buttons: Vec<InlineAction>,
   },
   Input {
      placeholder: String,
      action_id:   u64,
   },
}

enum CacheEntry {
   Pending,
   Ready(Vec<InlineBlock>),
}

enum WorkerMsg {
   Fetch(u64),
   Invoke(u64),
   Submit(u64, String),
}

const MAX_CACHE: usize = 32;

static ACTIVE_COUNT: AtomicUsize = AtomicUsize::new(0);
static TABS: LazyLock<RwLock<Vec<ProfileTabMeta>>> = LazyLock::new(|| RwLock::new(Vec::new()));
static CACHE: LazyLock<RwLock<HashMap<u64, CacheEntry>>> =
   LazyLock::new(|| RwLock::new(HashMap::new()));
static WORKER_TX: OnceLock<mpsc::Sender<WorkerMsg>> = OnceLock::new();

const unsafe extern "C" fn noop_drop(_data: *mut u8) {}

#[cfg(x86_desktop)]
static OPEN_REVIEWS_VTBL: RcFnVtbl = RcFnVtbl {
   drop_in_place: noop_drop as *const c_void,
   size:          0,
   align:         1,
   call_once:     open_reviews_clicked as *const c_void,
   call_mut:      open_reviews_clicked as *const c_void,
   call:          open_reviews_clicked as *const c_void,
   extra:         ptr::null(),
};

static ACTION_CLICK_VTBL: RcFnVtbl = RcFnVtbl {
   drop_in_place: noop_drop as *const c_void,
   size:          0,
   align:         1,
   call_once:     review_action_clicked as *const c_void,
   call_mut:      review_action_clicked as *const c_void,
   call:          review_action_clicked as *const c_void,
   extra:         ptr::null(),
};

/// Updates the UI-thread snapshot of registered `addProfileTab` entries.
pub fn sync_tabs(mut tabs: Vec<ProfileTabMeta>) {
   tabs.sort_by_key(|tab| (tab.priority, tab.id));
   let len = tabs.len();
   if let Some(first) = tabs.first() {
      log::debug!("desktop profile: active inline tab {:?}", first.title);
   }
   if let Ok(mut guard) = TABS.write() {
      *guard = tabs;
   }
   ACTIVE_COUNT.store(len, Ordering::Release);
   clear_cache();
   if len > 0 {
      ensure_worker();
   }
}

/// Stores freshly fetched inline profile blocks for `user_id` and redraws.
pub fn set_blocks(user_id: u64, blocks: Vec<InlineBlock>) {
   if let Ok(mut cache) = CACHE.write() {
      if cache.len() >= MAX_CACHE && !cache.contains_key(&user_id) {
         cache.clear();
      }
      cache.insert(user_id, CacheEntry::Ready(blocks));
   }
   crate::modal::force_redraw();
}

/// Invalidates cached inline profile blocks for `user_id` (or all users when
/// `None`) and requests a redraw so open profiles re-fetch immediately.
pub fn invalidate(user_id: Option<u64>) {
   if let Ok(mut cache) = CACHE.write() {
      match user_id {
         Some(id) => {
            cache.remove(&id);
         },
         None => cache.clear(),
      }
   }
   crate::modal::force_redraw();
}

fn clear_cache() {
   if let Ok(mut cache) = CACHE.write() {
      cache.clear();
   }
}

fn ensure_worker() -> &'static mpsc::Sender<WorkerMsg> {
   WORKER_TX.get_or_init(|| {
      let (tx, rx) = mpsc::channel::<WorkerMsg>();
      let _ = std::thread::Builder::new()
         .name("sunbird-profile-tab".to_owned())
         .spawn(move || {
            while let Ok(msg) = rx.recv() {
               match msg {
                  WorkerMsg::Fetch(user_id) => {
                     if let Some(engine) = phoenix_runtime::engine() {
                        crate::js::ui::fetch_inline_profile(&engine, user_id);
                     }
                  },
                  WorkerMsg::Invoke(action_id) => {
                     // `invoke_inline_profile_action` acquires `engine()` itself;
                     // never hold the engine lock across this call.
                     crate::js::ui::invoke_inline_profile_action(action_id);
                  },
                  WorkerMsg::Submit(action_id, value) => {
                     crate::js::ui::submit_inline_profile_input(action_id, value);
                  },
               }
            }
         });
      tx
   })
}

fn lookup_or_fetch(user_id: u64) -> Option<Vec<InlineBlock>> {
   if let Ok(cache) = CACHE.read()
      && let Some(entry) = cache.get(&user_id)
   {
      return match entry {
         CacheEntry::Ready(blocks) => Some(blocks.clone()),
         CacheEntry::Pending => None,
      };
   }
   let should_fetch = if let Ok(mut cache) = CACHE.write()
      && !cache.contains_key(&user_id)
   {
      if cache.len() >= MAX_CACHE {
         cache.clear();
      }
      cache.insert(user_id, CacheEntry::Pending);
      true
   } else {
      false
   };
   if should_fetch {
      let _ = ensure_worker().send(WorkerMsg::Fetch(user_id));
   }
   None
}

/// Submits text typed directly into the inline Reviews modal textbox on the
/// profile worker thread.
pub fn submit_review(action_id: u64, text: String) {
   if action_id != 0 {
      let _ = ensure_worker().send(WorkerMsg::Submit(action_id, text));
   }
}

/// Builds `(title, body, composer_input)` for [`crate::modal::open_reviews`].
pub fn build_reviews_modal(
   user_id: u64,
) -> (String, Option<crate::gpui::RawDiv>, Option<(String, u64)>) {
   let blocks = lookup_or_fetch(user_id);
   let title = blocks
      .as_deref()
      .and_then(|list| {
         list.iter().find_map(|blk| match blk {
            InlineBlock::Header { title, .. } if !title.is_empty() => Some(title.clone()),
            _ => None,
         })
      })
      .unwrap_or_else(|| "User Reviews".to_owned());
   let composer_input = blocks.as_deref().and_then(|list| {
      list.iter().find_map(|blk| match blk {
         InlineBlock::Input {
            placeholder,
            action_id,
         } => Some((placeholder.clone(), *action_id)),
         _ => None,
      })
   });
   let body = std::panic::catch_unwind(|| {
      crate::gpui::build_reviews_modal_body(blocks.as_deref(), &ACTION_CLICK_VTBL)
   })
   .ok()
   .flatten();
   (title, body, composer_input)
}

/// Rust ABI matching GPUI's `MouseDownEvent` listener (`gpui::element_press`).
#[cfg(x86_desktop)]
unsafe fn open_reviews_clicked(
   data: *const u8,
   _event: *mut u8,
   phase: u8,
   hitbox: *const c_void,
   window: *const c_void,
   _app: *mut u8,
) {
   let _ = std::panic::catch_unwind(|| {
      if phase != crate::modal::PHASE_BUBBLE || !crate::modal::hovered(hitbox, window) {
         return;
      }
      let user_id = data as u64;
      if user_id != 0 {
         // Dismiss the anchored mini profile popout via Escape first, then open
         // the Reviews modal once Discord has processed the popout close.
         use crate::os::DesktopOs as _;
         crate::os::Os::dismiss_popout();
         let _ = std::thread::Builder::new()
            .name("sunbird-open-reviews".to_owned())
            .spawn(move || {
               std::thread::sleep(std::time::Duration::from_millis(30));
               crate::modal::open_reviews(user_id);
            });
      }
   });
}

/// Rust ABI matching GPUI's `MouseDownEvent` listener for buttons inside the
/// `ReviewDB` modal (vote chevrons, `...` menu, pager, composer/authorize bar).
unsafe fn review_action_clicked(
   data: *const u8,
   _event: *mut u8,
   phase: u8,
   hitbox: *const c_void,
   window: *const c_void,
   _app: *mut u8,
) {
   let _ = std::panic::catch_unwind(|| {
      if phase != crate::modal::PHASE_BUBBLE || !crate::modal::hovered(hitbox, window) {
         return;
      }
      let action_id = data as u64;
      if action_id != 0 {
         let _ = ensure_worker().send(WorkerMsg::Invoke(action_id));
      }
   });
}

#[cfg(x86_desktop)]
mod x86 {
   use std::{
      ffi::c_void,
      ptr,
      sync::{
         OnceLock,
         atomic::{
            AtomicBool,
            AtomicUsize,
            Ordering,
         },
      },
   };

   use phoenix_hook::image::Image;
   use phoenix_sigs::desktop;

   use super::{
      ACTIVE_COUNT,
      OPEN_REVIEWS_VTBL,
      lookup_or_fetch,
   };
   use crate::gpui::{
      self,
      RawAnyElement,
   };

   type PopoutFooterFn = unsafe extern "C" fn(
      sret: *mut RawAnyElement,
      this: *const c_void,
      state: *const c_void,
      window: *mut c_void,
      cx: *mut c_void,
   ) -> *mut RawAnyElement;
   type StateThemeFn = unsafe extern "C" fn(state: *const c_void) -> u8;

   static ORIG_FOOTER: OnceLock<PopoutFooterFn> = OnceLock::new();
   static STATE_THEME_FN: OnceLock<StateThemeFn> = OnceLock::new();
   static USER_ID_OFFSET: AtomicUsize = AtomicUsize::new(0);
   static VARIANT_OFFSET: AtomicUsize = AtomicUsize::new(0);
   static LOGGED_FOOTER: AtomicBool = AtomicBool::new(false);

   /// Surface variant value (`*(this + variant_offset)`) for the full User
   /// Profile modal, which intentionally does not show the popout Reviews card.
   const FULL_MODAL_VARIANT: u8 = 1;

   pub fn hooked() -> bool {
      ORIG_FOOTER.get().is_some()
   }

   pub fn install(image: &Image<'static>, ix: &crate::located::LazyIndex<'_>) {
      let located = match crate::located::get("desktop::profile_modal", || {
         desktop::profile_modal(ix)
      }) {
         Ok(found) => found,
         Err(err) => {
            log::warn!("desktop profile modal: {err}");
            return;
         },
      };
      USER_ID_OFFSET.store(located.user_id_offset, Ordering::Release);
      VARIANT_OFFSET.store(located.variant_offset, Ordering::Release);
      if let Some(addr) = located.state_theme_fn {
         // SAFETY: `state_theme_fn` is a 1-arg read-only helper on `state`
         // located from `UserProfileView::render` and `popout_footer`.
         let _ = STATE_THEME_FN.set(unsafe { std::mem::transmute::<usize, StateThemeFn>(addr) });
      }

      // SAFETY: runs from `prepare` before Discord's threads; `footer_detour`
      // matches the verified 5-arg `AnyElement` sret ABI of `popout_footer`.
      if let Some(orig) = unsafe {
         crate::hook_sret::<PopoutFooterFn>(
            image,
            located.popout_footer,
            footer_detour as *const () as usize,
            "desktop profile modal: popout_footer hook failed",
         )
      } {
         let _ = ORIG_FOOTER.set(orig);
         log::info!(
            "desktop profile modal: hooked popout_footer @ {:#x} (user_id +{:#x}, variant +{:#x}, theme {:?})",
            located.popout_footer,
            located.user_id_offset,
            located.variant_offset,
            located.state_theme_fn,
         );
      }
   }

   /// Discord snowflakes (since 2015) are well above `1 << 40`.
   const MIN_SNOWFLAKE: u64 = 1 << 40;

   /// Reads `user_id` from `UserProfileView` (`this + user_id_offset`).
   ///
   /// # Safety
   ///
   /// `this` must point to a live `UserProfileView` struct.
   unsafe fn read_user_id(this: *const c_void) -> Option<u64> {
      let off = USER_ID_OFFSET.load(Ordering::Acquire);
      if this.is_null() || off == 0 {
         return None;
      }
      // SAFETY: `off` was decoded and cross-checked from `UserProfileView`.
      let user_id = unsafe { this.cast::<u8>().add(off).cast::<u64>().read_unaligned() };
      (user_id >= MIN_SNOWFLAKE).then_some(user_id)
   }

   unsafe extern "C" fn footer_detour(
      sret: *mut RawAnyElement,
      this: *const c_void,
      state: *const c_void,
      window: *mut c_void,
      cx: *mut c_void,
   ) -> *mut RawAnyElement {
      let Some(orig) = ORIG_FOOTER.get().copied() else {
         return sret;
      };
      // SAFETY: forwards all 5 arguments verbatim to `popout_footer`.
      let out = unsafe { orig(sret, this, state, window, cx) };
      if sret.is_null() || this.is_null() || ACTIVE_COUNT.load(Ordering::Acquire) == 0 {
         return out;
      }
      let var_off = VARIANT_OFFSET.load(Ordering::Acquire);
      if var_off == 0 {
         return out;
      }
      // SAFETY: `this` is Discord's live `UserProfileView`, and `var_off` is its
      // decoded surface variant byte.
      let variant = unsafe { this.cast::<u8>().add(var_off).read() };
      if variant == FULL_MODAL_VARIANT {
         return out;
      }
      // SAFETY: `this` is Discord's live `UserProfileView`.
      let Some(user_id) = (unsafe { read_user_id(this) }) else {
         return out;
      };
      if !LOGGED_FOOTER.swap(true, Ordering::Relaxed) {
         log::info!("desktop profile modal: compact User Reviews card active (variant {variant})");
      }
      let custom_profile_theme_light = if let Some(theme_fn) = STATE_THEME_FN.get().copied()
         && !state.is_null()
      {
         // SAFETY: `state` is Discord's live profile render state, and
         // `theme_fn` returns `0` (light Nitro), `1` (dark Nitro), or `2` (none).
         match unsafe { theme_fn(state) } {
            0 => Some(true),
            1 => Some(false),
            _ => None,
         }
      } else {
         None
      };
      let blocks = lookup_or_fetch(user_id);
      let Some(card) = std::panic::catch_unwind(|| {
         gpui::build_reviews_popout_card(
            user_id,
            blocks.as_deref(),
            custom_profile_theme_light,
            &OPEN_REVIEWS_VTBL,
         )
      })
      .ok()
      .flatten() else {
         return out;
      };
      // SAFETY: `sret` holds a valid 32-byte `gpui::AnyElement` written by
      // `orig`; stack the compact `User Reviews` card directly above the
      // `Message @...` footer.
      unsafe {
         if let Some(mut wrap) = gpui::v_stack(16.0) {
            let mut orig_any = ptr::read(sret);
            wrap = gpui::push_div(wrap, card);
            if gpui::push_any(&mut wrap, &mut orig_any) {
               gpui::write_any(wrap, sret);
            } else {
               ptr::write(sret, orig_any);
            }
         }
      }
      out
   }
}

#[cfg(x86_desktop)]
pub use x86::{
   hooked,
   install,
};

#[cfg(not(x86_desktop))]
pub fn hooked() -> bool {
   false
}

#[cfg(not(x86_desktop))]
pub fn install(
   _image: &phoenix_hook::image::Image<'static>,
   _ix: &crate::located::LazyIndex<'_>,
) {
}
