//! Native User Profile modal integration (`phoenix.ui.addProfileTab`) for
//! Desktop Phoenix.
//!
//! Hooks the full User Profile modal render (`modal_render`) to track the
//! active profile's `user_id`, and hooks its left-pane builder (`left_pane`)
//! to append a native GPUI section with buttons for each registered profile
//! tab (such as `ReviewDB`'s **Reviews**).

use std::{
   collections::{
      HashMap,
      VecDeque,
   },
   ffi::c_void,
   ptr,
   sync::{
      LazyLock,
      Mutex,
      OnceLock,
      PoisonError,
      RwLock,
      atomic::{
         AtomicU64,
         AtomicUsize,
         Ordering,
      },
      mpsc,
   },
};

use crate::gpui::{
   self,
   RawAnyElement,
   RcFnVtbl,
};

/// Snapshot of one registered `phoenix.ui.addProfileTab`.
#[derive(Clone, Debug)]
pub struct ProfileTabMeta {
   pub id:       u64,
   pub title:    String,
   pub priority: i32,
}

static ACTIVE_COUNT: AtomicUsize = AtomicUsize::new(0);
static TABS: LazyLock<RwLock<Vec<ProfileTabMeta>>> = LazyLock::new(|| RwLock::new(Vec::new()));
static CURRENT_USER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy)]
struct PendingOpen {
   tab_id:  u64,
   user_id: u64,
}

const MAX_CLICKS: usize = 256;

struct ClickTable {
   order: VecDeque<u64>,
   map:   HashMap<u64, PendingOpen>,
}

impl ClickTable {
   fn insert(&mut self, value: PendingOpen) -> u64 {
      let token = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
      while self.order.len() >= MAX_CLICKS {
         if let Some(old) = self.order.pop_front() {
            self.map.remove(&old);
         }
      }
      self.order.push_back(token);
      self.map.insert(token, value);
      token
   }
}

static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);
static CLICKS: LazyLock<Mutex<ClickTable>> = LazyLock::new(|| {
   Mutex::new(ClickTable {
      order: VecDeque::new(),
      map:   HashMap::new(),
   })
});
static WORKER_TX: OnceLock<mpsc::Sender<PendingOpen>> = OnceLock::new();

static CLICK_VTBL: RcFnVtbl = RcFnVtbl {
   drop_in_place: ptr::null(),
   size:          size_of::<u64>(),
   align:         align_of::<u64>(),
   call_once:     tab_clicked as *const c_void,
   call_mut:      tab_clicked as *const c_void,
   call:          tab_clicked as *const c_void,
   extra:         ptr::null(),
};

static WRAP_VTBL: RcFnVtbl = RcFnVtbl {
   drop_in_place: ptr::null(),
   size:          size_of::<u64>(),
   align:         align_of::<u64>(),
   call_once:     wrap_section_cb as *const c_void,
   call_mut:      wrap_section_cb as *const c_void,
   call:          wrap_section_cb as *const c_void,
   extra:         ptr::null(),
};

/// Updates the UI-thread snapshot of registered `addProfileTab` entries.
pub fn sync_tabs(mut tabs: Vec<ProfileTabMeta>) {
   tabs.sort_by_key(|tab| (tab.priority, tab.id));
   let len = tabs.len();
   if let Ok(mut guard) = TABS.write() {
      *guard = tabs;
   }
   ACTIVE_COUNT.store(len, Ordering::Release);
   if len > 0 {
      ensure_worker();
   }
}

fn ensure_worker() -> &'static mpsc::Sender<PendingOpen> {
   WORKER_TX.get_or_init(|| {
      let (tx, rx) = mpsc::channel::<PendingOpen>();
      let _ = std::thread::Builder::new()
         .name("sunbird-profile-tab".to_owned())
         .spawn(move || {
            while let Ok(req) = rx.recv() {
               if let Some(engine) = phoenix_runtime::engine() {
                  crate::js::ui::open_profile_tab(&engine, req.tab_id, req.user_id);
               }
            }
         });
      tx
   })
}

fn register_click(req: PendingOpen) -> u64 {
   CLICKS
      .lock()
      .unwrap_or_else(PoisonError::into_inner)
      .insert(req)
}

unsafe extern "C" fn tab_clicked(
   data: *const u64,
   _event: *const c_void,
   _window: *mut c_void,
   _app: *mut c_void,
) {
   if data.is_null() {
      return;
   }
   // SAFETY: `data` points to `RcInner::action_id` allocated by `alloc_rc_u64`.
   let token = unsafe { ptr::read_unaligned(data) };
   let req = CLICKS
      .lock()
      .unwrap_or_else(PoisonError::into_inner)
      .map
      .get(&token)
      .copied();
   if let Some(req) = req {
      let _ = ensure_worker().send(req);
   }
}

/// `Node::wrap_gpui` callback that renders our profile-tab buttons into `out`.
unsafe extern "C" fn wrap_section_cb(
   out: *mut RawAnyElement,
   data: *const u64,
   _children: *mut c_void,
   _window: *mut c_void,
   _cx: *mut c_void,
) -> *mut RawAnyElement {
   if out.is_null() || data.is_null() {
      return out;
   }
   // SAFETY: `data` holds the `user_id` stored by `alloc_rc_u64`.
   let user_id = unsafe { ptr::read_unaligned(data) };
   let tabs: Vec<(u64, String)> = TABS
      .read()
      .map_or_else(|_| Vec::new(), |guard| {
         guard.iter().map(|t| (t.id, t.title.clone())).collect()
      });
   let built = std::panic::catch_unwind(|| {
      gpui::build_profile_tabs_section(&tabs, &CLICK_VTBL, |tab_id| {
         register_click(PendingOpen { tab_id, user_id })
      })
   })
   .ok()
   .flatten();
   if let Some(elem) = built {
      // SAFETY: `out` is the caller's uninitialized `AnyElement` return slot.
      unsafe { ptr::write(out, elem) };
   } else if let Some(empty) = gpui::empty_any() {
      // SAFETY: fallback empty `AnyElement` so Discord never reads uninit memory.
      unsafe { ptr::write(out, empty) };
   }
   out
}

#[cfg(x86_desktop)]
mod x86 {
   use std::{
      ffi::c_void,
      sync::{
         OnceLock,
         atomic::Ordering,
      },
   };

   use phoenix_hook::image::Image;
   use phoenix_sigs::desktop;

   use super::{
      ACTIVE_COUNT,
      CURRENT_USER,
      WRAP_VTBL,
   };

   type ModalRenderFn = unsafe extern "C" fn(*const c_void, *mut c_void) -> *mut c_void;
   type LeftPaneFn = unsafe extern "C" fn(
      *const c_void,
      *const c_void,
      usize,
      *const c_void,
      u8,
      u8,
      *const c_void,
      *const c_void,
      *const c_void,
   ) -> *mut c_void;
   type NodeNewFn = unsafe extern "C" fn() -> *mut c_void;
   type NodeChildFn = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;

   struct Symbols {
      orig_modal:     ModalRenderFn,
      orig_left:      LeftPaneFn,
      user_id_offset: usize,
      node_new:       NodeNewFn,
      node_child:     NodeChildFn,
   }

   // SAFETY: function pointers and plain struct offsets into `Discord.exe`.
   unsafe impl Send for Symbols {}
   unsafe impl Sync for Symbols {}

   static SYMS: OnceLock<Symbols> = OnceLock::new();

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
      // SAFETY: runs from `prepare` before Discord's threads; detours match
      // the verified `modal_render` (2-arg) and `left_pane` (9-arg) ABIs.
      let (Some(orig_modal), Some(orig_left)) = (unsafe {
         (
            crate::hook::<ModalRenderFn>(
               image,
               located.modal_render,
               modal_detour as *const () as usize,
               "desktop profile modal: modal_render hook failed",
            ),
            crate::hook::<LeftPaneFn>(
               image,
               located.left_pane,
               left_pane_detour as *const () as usize,
               "desktop profile modal: left_pane hook failed",
            ),
         )
      }) else {
         return;
      };
      // SAFETY: `node_new` and `node_child` are verified Mana `Rc<Node>`
      // builders decoded from `modal_render`.
      let (node_new, node_child) = unsafe {
         (
            std::mem::transmute::<usize, NodeNewFn>(located.node_new),
            std::mem::transmute::<usize, NodeChildFn>(located.node_child),
         )
      };
      let _ = SYMS.set(Symbols {
         orig_modal,
         orig_left,
         user_id_offset: located.user_id_offset,
         node_new,
         node_child,
      });
      log::info!(
         "desktop profile modal: hooked modal @ {:#x}, left_pane @ {:#x} (user_id +{:#x})",
         located.modal_render,
         located.left_pane,
         located.user_id_offset
      );
   }

   unsafe extern "C" fn modal_detour(this: *const c_void, cx: *mut c_void) -> *mut c_void {
      let Some(syms) = SYMS.get() else {
         return std::ptr::null_mut();
      };
      let prev = CURRENT_USER.load(Ordering::Acquire);
      let user_id = if this.is_null() {
         0
      } else {
         // SAFETY: `this` is Discord's live profile modal state; tag `2` is
         // closed/empty, otherwise `user_id` sits at `+user_id_offset`.
         let tag = unsafe { this.cast::<u32>().read_unaligned() };
         if tag == 2 {
            0
         } else {
            unsafe {
               this.cast::<u8>()
                  .add(syms.user_id_offset)
                  .cast::<u64>()
                  .read_unaligned()
            }
         }
      };
      CURRENT_USER.store(user_id, Ordering::Release);
      // SAFETY: forwards both arguments verbatim to `modal_render`.
      let out = unsafe { (syms.orig_modal)(this, cx) };
      CURRENT_USER.store(prev, Ordering::Release);
      out
   }

   unsafe extern "C" fn left_pane_detour(
      a0: *const c_void,
      a1: *const c_void,
      a2: usize,
      a3: *const c_void,
      a4: u8,
      a5: u8,
      a6: *const c_void,
      a7: *const c_void,
      a8: *const c_void,
   ) -> *mut c_void {
      let Some(syms) = SYMS.get() else {
         return std::ptr::null_mut();
      };
      // SAFETY: forwards all 9 arguments verbatim to `left_pane`.
      let parent = unsafe { (syms.orig_left)(a0, a1, a2, a3, a4, a5, a6, a7, a8) };
      if parent.is_null() || ACTIVE_COUNT.load(Ordering::Acquire) == 0 {
         return parent;
      }
      let user_id = CURRENT_USER.load(Ordering::Acquire);
      if user_id == 0 {
         return parent;
      }
      // SAFETY: `node_new` returns a fresh `Rc<Node>`, `wrap_node_gpui`
      // installs our GPUI render callback on it, and `node_child` appends it
      // to `parent`.
      let mut child = unsafe { (syms.node_new)() };
      if child.is_null() {
         return parent;
      }
      if !unsafe { crate::headers::wrap_node_gpui(&raw mut child, user_id, &WRAP_VTBL) } {
         return parent;
      }
      unsafe { (syms.node_child)(parent, child) }
   }
}

#[cfg(x86_desktop)]
pub use x86::install;

#[cfg(not(x86_desktop))]
pub fn install(
   _image: &phoenix_hook::image::Image<'static>,
   _ix: &crate::located::LazyIndex<'_>,
) {
}
