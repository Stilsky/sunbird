//! Clickable profile banners and in-app image lightbox
//! (`phoenix.ui.viewProfileBanners`) for Desktop Phoenix.
//!
//! Hooks `ProfileBanner::render` to attach a pointing-hand cursor and
//! left-click listener when the profile has a banner image, then opens the
//! banner inside Sunbird's native GPUI modal overlay using Discord's own
//! `gpui::Img` element.

use std::{
   collections::{
      HashMap,
      VecDeque,
   },
   ffi::c_void,
   mem::MaybeUninit,
   ptr,
   sync::{
      LazyLock,
      Mutex,
      OnceLock,
      PoisonError,
      atomic::{
         AtomicBool,
         AtomicU64,
         Ordering,
      },
   },
};

use phoenix_hook::image::Image;
use phoenix_sigs::desktop;

use crate::gpui::{
   self,
   RawAnyElement,
   RawDiv,
   RcFnVtbl,
   W_FULL,
};

type BannerRenderFn = unsafe extern "C" fn(
   sret: *mut RawDiv,
   banner: *mut u8,
   window: *mut c_void,
   cx: *mut c_void,
) -> *mut RawDiv;
type ImgSetFitFn = unsafe extern "C" fn(*mut c_void, u8) -> *mut c_void;
type ImgFromUrlFn = unsafe extern "C" fn(*const u8, usize) -> *mut c_void;
type ImgNewFn = unsafe extern "C" fn(*mut u8, *mut c_void, *const u8) -> *mut u8;
type ImgIntoAnyFn = unsafe extern "C" fn(*mut RawAnyElement, *mut u8) -> *mut RawAnyElement;

const CURSOR_POINTING_HAND: u8 = 5;
/// `gpui::ObjectFit::Contain`, so the full banner fits without cropping.
const OBJECT_FIT_CONTAIN: u8 = 2;
/// `gpui::ObjectFit::Cover`, so square/circular avatars fill their bounds.
const OBJECT_FIT_COVER: u8 = 5;
const MAX_IMG_SIZE: usize = 0x600;
const MAX_PENDING_CLICKS: usize = 64;

/// GPUI `ElementId::NamedChild` (`0x28` bytes, tag `5`) backed by a static
/// `SharedString`, matching the exact layout `img_new` copies at `+0x2b8`.
#[repr(C, align(8))]
struct NamedElementId {
   tag:  u64,
   hash: u64,
   name: gpui::SharedString,
}

impl NamedElementId {
   const fn new(hash: u64, name: &'static str) -> Self {
      Self {
         tag: 5,
         hash,
         name: gpui::SharedString::from_static(name),
      }
   }
}

struct BannerSyms {
   orig_render:   BannerRenderFn,
   img_set_fit:   ImgSetFitFn,
   img_from_url:  Option<ImgFromUrlFn>,
   img_new:       ImgNewFn,
   img_into_any:  ImgIntoAnyFn,
   media_offset:  usize,
   rc_img_offset: usize,
   url_offset:    usize,
}

// SAFETY: function pointers and plain struct offsets into `Discord.exe`.
unsafe impl Send for BannerSyms {}
unsafe impl Sync for BannerSyms {}

static SYMS: OnceLock<BannerSyms> = OnceLock::new();
static ENABLED: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
struct PendingBanner {
   url:    String,
   rc_img: usize,
}

struct ClickTable {
   order: VecDeque<u64>,
   map:   HashMap<u64, PendingBanner>,
}

static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);
static CLICKS: LazyLock<Mutex<ClickTable>> = LazyLock::new(|| {
   Mutex::new(ClickTable {
      order: VecDeque::new(),
      map:   HashMap::new(),
   })
});

const unsafe extern "C" fn noop_drop(_data: *mut u8) {}

static BANNER_CLICK_VTBL: RcFnVtbl = RcFnVtbl {
   drop_in_place: noop_drop as *const c_void,
   size:          0,
   align:         1,
   call_once:     banner_click as *const c_void,
   call_mut:      banner_click as *const c_void,
   call:          banner_click as *const c_void,
   extra:         ptr::null(),
};

/// Installs the `ProfileBanner::render` hook from [`crate::prepare`].
pub fn install(image: &Image<'static>) {
   if !crate::X86_CODE {
      return;
   }
   let found = match crate::located::get("desktop::profile_banner", || {
      desktop::profile_banner(image)
   }) {
      Ok(found) => found,
      Err(err) => {
         log::warn!("view_icons: {err}, skipping");
         return;
      },
   };
   if found.img_size > MAX_IMG_SIZE {
      log::warn!(
         "view_icons: Img size {:#x} exceeds scratch {MAX_IMG_SIZE:#x}, skipping",
         found.img_size
      );
      return;
   }
   // SAFETY: `found.render` is `ProfileBanner::render`, hooked before Discord
   // threads run; `banner_render_detour` matches its 4-arg sret ABI.
   let Some(orig) = (unsafe {
      crate::hook::<BannerRenderFn>(
         image,
         found.render,
         banner_render_detour as *const () as usize,
         "ProfileBanner::render",
      )
   }) else {
      return;
   };
   // SAFETY: every function pointer was decoded from `ProfileBanner::render`.
   let _ = SYMS.set(unsafe {
      BannerSyms {
         orig_render:   orig,
         img_set_fit:   std::mem::transmute::<usize, ImgSetFitFn>(found.img_set_fit),
         img_from_url:  found
            .img_from_url
            .map(|addr| std::mem::transmute::<usize, ImgFromUrlFn>(addr)),
         img_new:       std::mem::transmute::<usize, ImgNewFn>(found.img_new),
         img_into_any:  std::mem::transmute::<usize, ImgIntoAnyFn>(found.img_into_any),
         media_offset:  found.media_offset,
         rc_img_offset: found.rc_img_offset,
         url_offset:    found.url_offset,
      }
   });
   log::info!(
      "view_icons: hooked ProfileBanner::render @ {:#x} (media +{:#x}, img {:#x} B)",
      found.render,
      found.media_offset,
      found.img_size,
   );
}

/// Enables or disables clickable profile banners and repaints open windows.
pub fn set_enabled(enabled: bool) {
   if ENABLED.swap(enabled, Ordering::AcqRel) != enabled {
      crate::accessories::invalidate_discord_windows();
   }
}

/// Builds a native GPUI `Img` `AnyElement` sized to fill its parent container
/// with `ObjectFit::Contain` from a live `Rc<ImgData>` pointer.
pub fn build_img_element(rc_img: usize) -> Option<RawAnyElement> {
   let syms = SYMS.get()?;
   if rc_img == 0 {
      return None;
   }
   let rc_ptr = ptr::with_exposed_provenance_mut::<c_void>(rc_img);
   // SAFETY: runs on GPUI's UI thread while `ActiveModal::Image` holds a live
   // reference to `rc_img`. Incrementing the non-atomic `RcBox.strong` at +0
   // clones one handle that `img_new` moves into GPUI's frame tree.
   unsafe {
      let strong = rc_ptr.cast::<usize>();
      let count = strong.read();
      if count == 0 || count == usize::MAX {
         return None;
      }
      strong.write(count + 1);
      let fitted = (syms.img_set_fit)(rc_ptr, OBJECT_FIT_CONTAIN);
      let id = NamedElementId::new(1, "sunbird-view-banner");
      let mut img = [0u8; MAX_IMG_SIZE];
      (syms.img_new)(img.as_mut_ptr(), fitted, (&raw const id).cast::<u8>());
      // `Img`'s `StyleRefinement` sits at offset 0 of the struct.
      gpui::style_raw(img.as_mut_ptr(), |s| {
         s.lengths(&s.at.size, W_FULL);
      });
      let mut any = MaybeUninit::<RawAnyElement>::uninit();
      (syms.img_into_any)(any.as_mut_ptr(), img.as_mut_ptr());
      Some(any.assume_init())
   }
}

/// Builds a native GPUI `Img` `AnyElement` from a remote `https://` image URL
/// with `ObjectFit::Cover`, sized to `size_px` with `radius_px` rounded corners.
pub fn build_url_img_element(
   url: &str,
   id_seed: u64,
   size_px: f32,
   radius_px: f32,
) -> Option<RawAnyElement> {
   let syms = SYMS.get()?;
   let img_from_url = syms.img_from_url?;
   if !url.starts_with("https://") {
      return None;
   }
   // SAFETY: runs on GPUI's UI thread; `img_from_url` clones the URL string
   // into Discord's own `Rc<str>` and returns an owned `Rc<ImgData>` that
   // `img_new` moves into GPUI's frame tree.
   unsafe {
      let rc_img = img_from_url(url.as_ptr(), url.len());
      if rc_img.is_null() {
         return None;
      }
      let fitted = (syms.img_set_fit)(rc_img, OBJECT_FIT_COVER);
      let id = NamedElementId::new(id_seed, "sunbird-url-img");
      let mut img = [0u8; MAX_IMG_SIZE];
      (syms.img_new)(img.as_mut_ptr(), fitted, (&raw const id).cast::<u8>());
      // `Img`'s `StyleRefinement` sits at offset 0 of the struct.
      gpui::style_raw(img.as_mut_ptr(), |s| {
         s.lengths(&s.at.size, gpui::gpui_px(size_px));
         s.lengths(&s.at.corner_radii, gpui::gpui_px(radius_px));
         s.float(s.at.flex_shrink, 0.0);
      });
      let mut any = MaybeUninit::<RawAnyElement>::uninit();
      (syms.img_into_any)(any.as_mut_ptr(), img.as_mut_ptr());
      Some(any.assume_init())
   }
}

/// Releases one `Rc<ImgData>` strong reference when an image modal closes, if
/// another owner still holds it.
#[expect(
   clippy::missing_const_for_fn,
   reason = "mutates a live GPUI RcBox at runtime"
)]
pub fn release_img_ref(rc_img: usize) {
   if rc_img == 0 {
      return;
   }
   let strong = ptr::with_exposed_provenance_mut::<usize>(rc_img);
   // SAFETY: called on the UI thread when closing `ActiveModal::Image`; only
   // decrements when `count > 1` so we never trigger a drop without Discord's
   // allocator drop glue.
   unsafe {
      let count = strong.read();
      if count > 1 {
         strong.write(count - 1);
      }
   }
}

fn upgrade_size(url: &str) -> String {
   if let Some(pos) = url.find("size=") {
      let after = &url[pos + 5..];
      let digits = after.bytes().take_while(u8::is_ascii_digit).count();
      if digits > 0 {
         let mut out = String::with_capacity(url.len() + 4);
         out.push_str(&url[..pos + 5]);
         out.push_str("4096");
         out.push_str(&after[digits..]);
         return out;
      }
   }
   let sep = if url.contains('?') { '&' } else { '?' };
   format!("{url}{sep}size=4096")
}

/// Extracts `(full_res_url, rc_img)` from a live `ProfileBanner` before
/// `ProfileBanner::render` consumes it.
unsafe fn read_banner(syms: &BannerSyms, banner: *const u8) -> Option<PendingBanner> {
   if banner.is_null() {
      return None;
   }
   // SAFETY: `banner` is the live `ProfileBanner` passed to `render`; offsets
   // were decoded by `desktop::profile_banner`.
   unsafe {
      let tag = banner.add(syms.media_offset).read();
      if tag == 0xFF {
         return None;
      }
      let rc_img = banner
         .add(syms.rc_img_offset)
         .cast::<usize>()
         .read_unaligned();
      let url_rc = banner
         .add(syms.url_offset)
         .cast::<*const u8>()
         .read_unaligned();
      let url_len = banner
         .add(syms.url_offset + 8)
         .cast::<usize>()
         .read_unaligned();
      if rc_img == 0 || url_rc.is_null() || !(8..4096).contains(&url_len) {
         return None;
      }
      // `RcBox<str>` stores `[strong: usize, weak: usize, utf8...]`.
      let bytes = std::slice::from_raw_parts(url_rc.add(16), url_len);
      let url = std::str::from_utf8(bytes).ok()?;
      if !url.starts_with("https://") {
         return None;
      }
      Some(PendingBanner {
         url: upgrade_size(url),
         rc_img,
      })
   }
}

fn register_click(entry: PendingBanner) -> u64 {
   let token = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
   let mut table = CLICKS.lock().unwrap_or_else(PoisonError::into_inner);
   while table.order.len() >= MAX_PENDING_CLICKS {
      if let Some(old) = table.order.pop_front() {
         table.map.remove(&old);
      }
   }
   table.order.push_back(token);
   table.map.insert(token, entry);
   token
}

unsafe extern "C" fn banner_render_detour(
   sret: *mut RawDiv,
   banner: *mut u8,
   window: *mut c_void,
   cx: *mut c_void,
) -> *mut RawDiv {
   let Some(syms) = SYMS.get() else {
      return sret;
   };
   let pending = if ENABLED.load(Ordering::Relaxed) {
      // SAFETY: `banner` is live before `orig_render` consumes it.
      std::panic::catch_unwind(|| unsafe { read_banner(syms, banner) })
         .ok()
         .flatten()
   } else {
      None
   };
   // SAFETY: forwards to Discord's `ProfileBanner::render` with identical args.
   let out = unsafe { (syms.orig_render)(sret, banner, window, cx) };
   if let Some(entry) = pending
      && !out.is_null()
   {
      let _ = std::panic::catch_unwind(|| {
         let token = register_click(entry);
         // SAFETY: `ProfileBanner::render` writes a `Stateful<Div>` (`0x88` B,
         // layout-identical to `RawDiv`) into `out`.
         let div = unsafe { &mut *out };
         gpui::style_div(div, |s| {
            s.set(s.at.mouse_cursor, CURSOR_POINTING_HAND);
         });
         crate::modal::listen_mouse_down(
            div,
            ptr::without_provenance_mut(usize::try_from(token).unwrap_or(0)),
            &BANNER_CLICK_VTBL,
         );
      });
   }
   out
}

/// Rust ABI matching GPUI's `MouseDownEvent` listener (`gpui::element_press`).
unsafe fn banner_click(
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
      let token = data as u64;
      let Some(entry) = CLICKS
         .lock()
         .unwrap_or_else(PoisonError::into_inner)
         .map
         .get(&token)
         .cloned()
      else {
         return;
      };
      // Retain one `Rc<ImgData>` reference while the lightbox modal is open.
      if entry.rc_img != 0 {
         let strong = ptr::with_exposed_provenance_mut::<usize>(entry.rc_img);
         // SAFETY: runs on GPUI's UI thread while the clicked banner is live.
         unsafe {
            let count = strong.read();
            if count > 0 && count < usize::MAX {
               strong.write(count + 1);
            }
         }
      }
      crate::modal::open_image(entry.url, entry.rc_img);
   });
}
