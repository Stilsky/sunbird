//! Plugin icons after the author's name in message headers
//! (`phoenix.ui.addMessageHeaderDecoration`) on Desktop Phoenix.
//!
//! Headers are Discord's own `Rc<Node>` trees, not GPUI elements. Each display
//! mode's header row adds the name wrapper with one `child_node` call, found by
//! [`desktop::message_header`]; those calls are pointed at [`name_detour`],
//! which adds the decorations' icons as Discord's node SVG leaves right after.
//!
//! The header only knows the message id, so a worker looks its author up in
//! Phoenix's message store once per message.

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
         Ordering,
      },
      mpsc,
   },
};

use phoenix_hook::image::Image;
use phoenix_sigs::{
   desktop,
   locate::message,
};

use crate::{
   accessories::{
      self,
      invalidate_discord_windows,
   },
   cache::BoundedCache,
   members::{
      HEADERS,
      MIN_SNOWFLAKE,
   },
};

/// `child_node(node, child) -> node`, `Rc<Node>` handles in and out.
type ChildNodeFn = unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void;
/// `svg_new(out, path ptr, path len, size)`, writing a node SVG leaf.
type SvgNewFn = unsafe extern "C" fn(*mut u8, *const u8, usize, f32) -> *mut u8;
/// `push_svg(node, &leaf) -> node`, moving the leaf into a child.
type PushSvgFn = unsafe extern "C" fn(*mut c_void, *mut u8) -> *mut c_void;
/// `node_new() -> Rc<Node>`.
type NodeNewFn = unsafe extern "C" fn() -> *mut c_void;
/// `set_inline(node, 1) -> node`.
type SetInlineFn = unsafe extern "C" fn(*mut c_void, u8) -> *mut c_void;
/// `set_margin_left(node, px: f32) -> node`.
type SetMarginLeftFn = unsafe extern "C" fn(*mut c_void, f32) -> *mut c_void;
/// `set_typography(node, variant: u16) -> node`.
type SetTypographyFn = unsafe extern "C" fn(*mut c_void, u16) -> *mut c_void;
/// `set_text_color(node, rgba: u32) -> node`.
type SetTextColorFn = unsafe extern "C" fn(*mut c_void, u32) -> *mut c_void;
/// `SharedString::from_str(out, ptr, len) -> out`.
type SharedStrNewFn = unsafe extern "C" fn(*mut u8, *const u8, usize) -> *mut u8;
/// `Node::push_child(node, &child, push_impl) -> node`.
type PushChildFn =
   unsafe extern "C" fn(*mut c_void, *const NodeChildText, *const c_void) -> *mut c_void;
/// `Rc<Node>::make_mut(&mut node) -> *mut Node`.
type NodeMakeMutFn = unsafe extern "C" fn(*mut *mut c_void) -> *mut c_void;
/// `Node::interactivity_mut(node) -> *mut Interactivity`.
type InteractivityMutFn = unsafe extern "C" fn(*mut c_void) -> *mut u8;
/// Drops `Option<Rc<dyn Fn>>` at `interactivity + slot_offset`.
type DropWrapSlotFn = unsafe extern "C" fn(*mut u8);
/// `Div::children(sret: *mut RawDiv, div: *mut RawDiv, children: *mut [u8; 24]) -> *mut RawDiv`.
type DivChildrenFn = unsafe extern "C" fn(
   *mut crate::gpui::RawDiv,
   *mut crate::gpui::RawDiv,
   *mut [u8; 24],
) -> *mut crate::gpui::RawDiv;

struct WrapSymbols {
   make_mut:          NodeMakeMutFn,
   interactivity_mut: InteractivityMutFn,
   drop_slot:         DropWrapSlotFn,
   slot_offset:       usize,
   div_children:      DivChildrenFn,
}

#[derive(Clone)]
struct PendingTooltip {
   id:  String,
   tip: String,
}

struct TooltipTable {
   order: VecDeque<u64>,
   map:   HashMap<u64, PendingTooltip>,
}

const MAX_TOOLTIPS: usize = 2048;
static NEXT_TOOLTIP_TOKEN: AtomicU64 = AtomicU64::new(1);
static TOOLTIPS: LazyLock<Mutex<TooltipTable>> = LazyLock::new(|| {
   Mutex::new(TooltipTable {
      order: VecDeque::new(),
      map:   HashMap::new(),
   })
});

static WRAP_VTBL: crate::gpui::RcFnVtbl = crate::gpui::RcFnVtbl {
   drop_in_place: ptr::null(),
   size:          size_of::<u64>(),
   align:         align_of::<u64>(),
   call_once:     wrap_tooltip_cb as *const c_void,
   call_mut:      wrap_tooltip_cb as *const c_void,
   call:          wrap_tooltip_cb as *const c_void,
   extra:         ptr::null(),
};

static WRAP_ROW_VTBL: crate::gpui::RcFnVtbl = crate::gpui::RcFnVtbl {
   drop_in_place: ptr::null(),
   size:          size_of::<u64>(),
   align:         align_of::<u64>(),
   call_once:     wrap_row_cb as *const c_void,
   call_mut:      wrap_row_cb as *const c_void,
   call:          wrap_row_cb as *const c_void,
   extra:         ptr::null(),
};

/// `NodeChild::Text(SharedString)`: discriminant at `+0`, 24-byte `SharedString`
/// at `+8`.
#[repr(C, align(8))]
struct NodeChildText {
   tag:  u32,
   _pad: u32,
   text: [u8; 24],
}

/// Room for the leaf, which is 0x38 bytes on builds so far; a larger one turns
/// the feature off.
const LEAF_WORDS: usize = 32;
/// The box each header icon gets, in px. Plugins place the shape inside it
/// with their SVG's viewBox.
const ICON_SIZE: f32 = 24.0;
/// Left spacing before each inline header text span, in px.
const TEXT_MARGIN_LEFT: f32 = 6.0;
/// Default muted timestamp text color (ARGB) when a plugin omits `color`.
const DEFAULT_TEXT_COLOR: u32 = 0xFF94_9BA4;
/// One detour per header builder.
const SITES: usize = desktop::MAX_HEADER_BUILDERS;

struct TextSymbols {
   node_new:       NodeNewFn,
   set_inline:     Option<SetInlineFn>,
   margin_left:    Option<SetMarginLeftFn>,
   typography:     Option<(SetTypographyFn, u16)>,
   text_color:     Option<SetTextColorFn>,
   shared_str_new: SharedStrNewFn,
   push_child:     PushChildFn,
   push_impl:      usize,
   text_tag:       u32,
   node_wrap:      Option<WrapSymbols>,
}

pub struct Symbols {
   child_node:   ChildNodeFn,
   svg_new:      SvgNewFn,
   push_svg:     PushSvgFn,
   svg_color:    usize,
   text:         TextSymbols,
   /// `[frame+slot]` holds the message id at each name site.
   slots:        Vec<usize>,
   /// Original callees at each timestamp site (`child_node` or `child_node_opt`).
   time_callees: Vec<ChildNodeFn>,
   /// `[frame+slot]` holds the message id at each timestamp site.
   time_slots:   Vec<usize>,
}

type ContentFinalizeFn =
   unsafe extern "C" fn(*mut c_void, usize, usize, *const c_void) -> *mut c_void;

static SYMBOLS: OnceLock<Symbols> = OnceLock::new();
static ORIG_CONTENT_FINALIZE: OnceLock<ContentFinalizeFn> = OnceLock::new();
static CONTENT_MSG_ID_OFFSET: std::sync::atomic::AtomicUsize =
   std::sync::atomic::AtomicUsize::new(0);

/// Whether the inner message-content node hook is active (rendering edit
/// history directly above the current message text).
pub fn content_hooked() -> bool {
   ORIG_CONTENT_FINALIZE.get().is_some()
}

/// Hooks the header builders' name and timestamp calls, from `DllMain`.
pub fn install(image: &Image<'static>, found: Result<Located, String>) {
   let (symbols, sites, time_sites, frame, content_finalize, msg_id_offset) = match found {
      Ok(found) => found,
      Err(err) => {
         log::warn!("desktop headers: {err}, skipping");
         return;
      },
   };
   let name_detours: [usize; SITES] = [
      name_detour::<0> as *const () as usize,
      name_detour::<1> as *const () as usize,
      name_detour::<2> as *const () as usize,
   ];
   let time_detours: [usize; SITES] = [
      time_detour::<0> as *const () as usize,
      time_detour::<1> as *const () as usize,
      time_detour::<2> as *const () as usize,
   ];
   let child_node = symbols.child_node as usize;
   let time_callees: Vec<usize> = symbols.time_callees.iter().map(|&f| f as usize).collect();
   if SYMBOLS.set(symbols).is_err() {
      return;
   }
   let frame = frame.island(phoenix_hook::x86::Abi::of(image).arg(2));
   for (site, detour) in sites.into_iter().zip(name_detours) {
      // SAFETY: runs from `prepare` before Discord threads execute; the island
      // only sets the third argument register, which the two-argument
      // `child_node` does not read, and the detour calls `child_node` itself,
      // stored above.
      match unsafe { image.hook_call(site, &frame, detour) } {
         Ok(target) if target == child_node => {
            log::info!("desktop headers: hooked the header name @ {site:#x}");
         },
         Ok(target) => log::warn!("desktop headers: {site:#x} called {target:#x}"),
         Err(err) => log::warn!("desktop headers: header name hook failed: {err}"),
      }
   }
   for ((site, expected), detour) in time_sites
      .into_iter()
      .zip(time_callees)
      .zip(time_detours)
   {
      // SAFETY: same as `name_detour`; the timestamp attach call takes two
      // arguments (`header_row`, `timestamp_node`), so the island's third
      // argument (`frame`) is unused by the original callee.
      match unsafe { image.hook_call(site, &frame, detour) } {
         Ok(target) if target == expected => {
            log::info!("desktop headers: hooked the header timestamp @ {site:#x}");
         },
         Ok(target) => log::warn!("desktop headers: timestamp {site:#x} called {target:#x}"),
         Err(err) => log::warn!("desktop headers: header timestamp hook failed: {err}"),
      }
   }
   if let Some(addr) = content_finalize {
      CONTENT_MSG_ID_OFFSET.store(msg_id_offset, Ordering::Release);
      // SAFETY: runs from `prepare` before Discord threads execute;
      // `content_finalize_detour` matches the verified 4-arg `Rc<Node>` ABI.
      if let Some(orig) = unsafe {
         crate::hook::<ContentFinalizeFn>(
            image,
            addr,
            content_finalize_detour as *const () as usize,
            "desktop headers: content_finalize hook failed",
         )
      } {
         let _ = ORIG_CONTENT_FINALIZE.set(orig);
         log::info!(
            "desktop headers: hooked message content finalize @ {addr:#x} (msg_id +{msg_id_offset:#x})"
         );
      }
   }
}

#[expect(
   clippy::too_many_lines,
   reason = "builds the edit history flex rows natively"
)]
unsafe extern "C" fn content_finalize_detour(
   node: *mut c_void,
   a1: usize,
   a2: usize,
   msg_view: *const c_void,
) -> *mut c_void {
   let Some(orig) = ORIG_CONTENT_FINALIZE.get().copied() else {
      return node;
   };
   // SAFETY: forwards all 4 arguments verbatim to `content_finalize`.
   let content = unsafe { orig(node, a1, a2, msg_view) };
   if content.is_null() || msg_view.is_null() || !accessories::active() {
      return content;
   }
   let msg_off = CONTENT_MSG_ID_OFFSET.load(Ordering::Acquire);
   if msg_off == 0 {
      return content;
   }
   // SAFETY: `msg_view` is Discord's live `&MessageViewData` and `msg_off` is
   // its decoded `message_id` offset.
   let message_id = unsafe { msg_view.cast::<u8>().add(msg_off).cast::<u64>().read_unaligned() };
   if message_id == 0 {
      return content;
   }
   let edits = accessories::lookup_cached_edits(message_id);
   if edits.is_empty() {
      return content;
   }
   let Some(symbols) = SYMBOLS.get() else {
      return content;
   };
   let t = &symbols.text;
   // SAFETY: builds a vertical wrapper `Rc<Node>` with `content` (the header
   // row `Username [Tag] Timestamp`) FIRST, followed directly underneath by
   // each previous edit on a horizontal flex row (`old_text` at full message
   // size + small `(edited)` caption tag), sitting right above the current
   // message body (`so (edited)`).
   unsafe {
      let mut wrapper = (t.node_new)();
      if wrapper.is_null() {
         return content;
      }
      wrapper = (symbols.child_node)(wrapper, content);
      if wrapper.is_null() {
         return content;
      }
      for (old_text, color) in &edits {
         let mut row = (t.node_new)();
         if row.is_null() {
            continue;
         }
         let text_rgba = accessories::argb_to_rgba(color.unwrap_or(DEFAULT_TEXT_COLOR));
         let tag_rgba = accessories::argb_to_rgba(color.unwrap_or(0xB894_9BA4));

         let mut text_span = (t.node_new)();
         if !text_span.is_null() {
            if let Some(set_text_color) = t.text_color {
               text_span = set_text_color(text_span, text_rgba);
            }
            if !text_span.is_null() {
               let mut child = NodeChildText {
                  tag:  t.text_tag,
                  _pad: 0,
                  text: [0; 24],
               };
               (t.shared_str_new)(child.text.as_mut_ptr(), old_text.as_ptr(), old_text.len());
               text_span = (t.push_child)(text_span, &raw const child, t.push_impl as *const c_void);
            }
            if !text_span.is_null() {
               row = (symbols.child_node)(row, text_span);
            }
         }

         let mut tag_span = (t.node_new)();
         if !tag_span.is_null() {
            if let Some(margin_left) = t.margin_left {
               tag_span = margin_left(tag_span, 4.0);
            }
            if !tag_span.is_null()
               && let Some((set_typography, variant)) = t.typography
            {
               tag_span = set_typography(tag_span, variant);
            }
            if !tag_span.is_null()
               && let Some(set_text_color) = t.text_color
            {
               tag_span = set_text_color(tag_span, tag_rgba);
            }
            if !tag_span.is_null() {
               const TAG: &str = "(edited)";
               let mut child = NodeChildText {
                  tag:  t.text_tag,
                  _pad: 0,
                  text: [0; 24],
               };
               (t.shared_str_new)(child.text.as_mut_ptr(), TAG.as_ptr(), TAG.len());
               tag_span = (t.push_child)(tag_span, &raw const child, t.push_impl as *const c_void);
            }
            if !tag_span.is_null() {
               row = (symbols.child_node)(row, tag_span);
            }
         }

         if !row.is_null() {
            if let Some(w) = t.node_wrap.as_ref()
               && let Some(rc_ptr) = crate::gpui::alloc_rc_u64(0)
            {
               let node_data = (w.make_mut)(&raw mut row);
               let inter = (w.interactivity_mut)(node_data);
               let slot = inter.add(w.slot_offset);
               (w.drop_slot)(slot);
               slot
                  .cast::<*mut crate::gpui::RcInner>()
                  .write_unaligned(rc_ptr);
               slot
                  .add(8)
                  .cast::<*const crate::gpui::RcFnVtbl>()
                  .write_unaligned(&raw const WRAP_ROW_VTBL);
            }
            wrapper = (symbols.child_node)(wrapper, row);
            if wrapper.is_null() {
               return content;
            }
         }
      }
      wrapper
   }
}

/// The symbols, the name calls, the timestamp calls, what the detours read
/// the message id from, and the inner message-content finalize hook.
type Located = (
   Symbols,
   Vec<usize>,
   Vec<usize>,
   desktop::Frame,
   Option<usize>,
   usize,
);

/// Finds [`Located`]. Runs before any hook goes in.
pub fn locate(image: &Image<'_>, ix: &crate::located::LazyIndex<'_>) -> Result<Located, String> {
   let row = crate::located::get("message::message_row", || message::message_row(ix))?;
   let body = crate::located::get("message::message_body", || {
      message::message_body(ix, row.func)
   })?;
   let header = crate::located::get("desktop::message_header", || {
      desktop::message_header(image, body.func)
   })?;
   if header.sites.len() > SITES {
      return Err(format!("{} header name calls", header.sites.len()));
   }
   if header.time_sites.len() > SITES {
      return Err(format!("{} header timestamp calls", header.time_sites.len()));
   }
   let svg = header.svg;
   if svg.size > LEAF_WORDS * 8 {
      return Err(format!("the node SVG leaf is {:#x} bytes", svg.size));
   }
   let t = header.text;
   // SAFETY: decoded from Discord's own calls with these exact signatures.
   let symbols = unsafe {
      Symbols {
         child_node:   std::mem::transmute::<usize, ChildNodeFn>(header.child_node),
         svg_new:      std::mem::transmute::<usize, SvgNewFn>(svg.new),
         push_svg:     std::mem::transmute::<usize, PushSvgFn>(svg.push),
         svg_color:    svg.color,
         text:         TextSymbols {
            node_new:       std::mem::transmute::<usize, NodeNewFn>(t.new),
            set_inline:     t
               .set_inline
               .map(|f| std::mem::transmute::<usize, SetInlineFn>(f)),
            margin_left:    t
               .margin_left
               .map(|f| std::mem::transmute::<usize, SetMarginLeftFn>(f)),
            typography:     t
               .typography
               .map(|(f, v)| (std::mem::transmute::<usize, SetTypographyFn>(f), v)),
            text_color:     t
               .text_color
               .map(|f| std::mem::transmute::<usize, SetTextColorFn>(f)),
            shared_str_new: std::mem::transmute::<usize, SharedStrNewFn>(t.shared_str_new),
            push_child:     std::mem::transmute::<usize, PushChildFn>(t.push_child),
            push_impl:      t.push_impl,
            text_tag:       t.text_tag,
            node_wrap:      t.node_wrap.map(|w| WrapSymbols {
               make_mut:          std::mem::transmute::<usize, NodeMakeMutFn>(w.make_mut),
               interactivity_mut: std::mem::transmute::<usize, InteractivityMutFn>(
                  w.interactivity_mut,
               ),
               drop_slot:         std::mem::transmute::<usize, DropWrapSlotFn>(w.drop_slot),
               slot_offset:       w.slot_offset,
               div_children:      std::mem::transmute::<usize, DivChildrenFn>(w.div_children),
            }),
         },
         slots:        header.sites.iter().map(|site| site.slot).collect(),
         time_callees: header
            .time_sites
            .iter()
            .map(|site| std::mem::transmute::<usize, ChildNodeFn>(site.callee))
            .collect(),
         time_slots:   header.time_sites.iter().map(|site| site.slot).collect(),
      }
   };
   let sites = header.sites.iter().map(|site| site.site).collect();
   let time_sites = header.time_sites.iter().map(|site| site.site).collect();
   Ok((
      symbols,
      sites,
      time_sites,
      header.frame,
      header.content_finalize,
      body.message_id,
   ))
}

/// Message id to author id, `0` while the lookup is pending or found nothing.
static AUTHORS: LazyLock<RwLock<BoundedCache<u64>>> =
   LazyLock::new(|| RwLock::new(BoundedCache::new(MAX_AUTHORS)));
static RESOLVER: OnceLock<mpsc::Sender<u64>> = OnceLock::new();
const MAX_AUTHORS: usize = 8192;

/// The author of `message_id`, queueing the store lookup when unknown.
fn author_of(message_id: u64) -> Option<u64> {
   if let Some(&author) = AUTHORS.read().ok()?.get(message_id) {
      return (author != 0).then_some(author);
   }
   let queue = AUTHORS.write().is_ok_and(|mut map| {
      if map.contains_key(message_id) {
         return false;
      }
      map.insert(message_id, 0);
      true
   });
   if queue {
      let _ = resolver().send(message_id);
   }
   None
}

fn resolver() -> &'static mpsc::Sender<u64> {
   RESOLVER.get_or_init(|| {
      let (tx, rx) = mpsc::channel::<u64>();
      let _ = std::thread::Builder::new()
         .name("sunbird-authors".to_owned())
         .spawn(move || {
            while let Ok(message_id) = rx.recv() {
               let Some(revision) = AUTHORS.read().ok().and_then(|map| {
                  if map.get(message_id) == Some(&0) {
                     map.revision(message_id)
                  } else {
                     None
                  }
               }) else {
                  continue;
               };
               let author = crate::js::ui::cached_author(message_id).or_else(|| {
                  // Live messages render before Discord flushes them to
                  // `cache.sqlite`; give the store writer a brief window.
                  std::thread::sleep(std::time::Duration::from_millis(250));
                  crate::js::ui::cached_author(message_id)
               });
               let Some(author) = author else {
                  // Do not leave `0` stuck in `AUTHORS`, or the message will
                  // never retry once `cache.sqlite` catches up.
                  if let Ok(mut map) = AUTHORS.write()
                     && map.revision(message_id) == Some(revision)
                  {
                     map.remove(message_id);
                  }
                  continue;
               };
               let stored = AUTHORS
                  .write()
                  .is_ok_and(|mut map| map.replace_at(message_id, revision, author).is_some());
               // Queues the decorations, or redraws with ones already known.
               if stored && HEADERS.lookup(author).is_some() {
                  invalidate_discord_windows();
               }
            }
         });
      tx
   })
}

/// The header decorations drawn for `message_id`'s author, queueing what is
/// unknown.
fn items_for_message(message_id: u64) -> Vec<accessories::RenderedAccessory> {
   if message_id < MIN_SNOWFLAKE {
      return Vec::new();
   }
   author_of(message_id)
      .and_then(|author| HEADERS.lookup(author))
      .unwrap_or_default()
}

/// The icons the header decorations drew for `message_id`'s author, queueing
/// what is unknown (used on macOS arm64 where text spans are not yet wired).
#[cfg(arm64_desktop)]
fn icons_for_message(message_id: u64) -> Vec<(&'static str, Option<u32>, Option<String>)> {
   items_for_message(message_id)
      .into_iter()
      .flat_map(|item| item.icons)
      .collect()
}

/// Reads the message id from `[frame+slot]` at a header builder detour site.
fn message_id_at(slots: &[usize], site: usize, frame: *const u8) -> u64 {
   let Some(&slot) = slots.get(site) else {
      return 0;
   };
   // SAFETY: the builder keeps the message id at `[frame+slot]` at the call.
   unsafe { frame.add(slot).cast::<u64>().read_unaligned() }
}

fn register_tooltip(id: String, tip: String) -> u64 {
   let token = NEXT_TOOLTIP_TOKEN.fetch_add(1, Ordering::Relaxed);
   let mut table = TOOLTIPS.lock().unwrap_or_else(PoisonError::into_inner);
   while table.order.len() >= MAX_TOOLTIPS {
      if let Some(old) = table.order.pop_front() {
         table.map.remove(&old);
      }
   }
   table.order.push_back(token);
   table.map.insert(token, PendingTooltip { id, tip });
   token
}

/// `Node::wrap_gpui` callback: moves the rendered SVG icon `children` into a
/// `RawDiv` and wraps it in Mana's `Clickable` so hovering shows the native
/// tooltip popup above the icon.
unsafe extern "C" fn wrap_tooltip_cb(
   sret: *mut crate::gpui::RawAnyElement,
   data: *const u64,
   children: *mut [u8; 24],
) -> *mut crate::gpui::RawAnyElement {
   if sret.is_null() {
      return sret;
   }
   let _ = std::panic::catch_unwind(|| {
      let Some(wrap) = SYMBOLS.get().and_then(|s| s.text.node_wrap.as_ref()) else {
         return;
      };
      let Some(mut raw_div) = crate::gpui::raw_div() else {
         return;
      };
      let mut with_kids = crate::gpui::RawDiv::zeroed();
      // SAFETY: `div_children` moves `raw_div` and `children` (`Vec<AnyElement>`)
      // into `with_kids`.
      unsafe { (wrap.div_children)(&raw mut with_kids, &raw mut raw_div, children) };
      let entry = (!data.is_null())
         .then(|| {
            // SAFETY: `data` points to the `u64` token inside `alloc_rc_u64`.
            let token = unsafe { ptr::read_unaligned(data) };
            TOOLTIPS
               .lock()
               .unwrap_or_else(PoisonError::into_inner)
               .map
               .get(&token)
               .cloned()
         })
         .flatten();
      if let Some(entry) = entry {
         let any = crate::composer::buttons::tooltip_wrap(with_kids, &entry.id, &entry.tip);
         // SAFETY: `sret` is GPUI's uninitialized `AnyElement` return slot.
         unsafe { sret.write(any) };
      } else {
         crate::gpui::write_any(with_kids, sret);
      }
   });
   sret
}

/// `Node::wrap_gpui` callback that lays an edit-history row's children
/// (`old_text` and `(edited)`) out horizontally on one line via GPUI's `h_row`.
unsafe extern "C" fn wrap_row_cb(
   sret: *mut crate::gpui::RawAnyElement,
   _data: *const u64,
   children: *mut [u8; 24],
) -> *mut crate::gpui::RawAnyElement {
   if sret.is_null() {
      return sret;
   }
   let _ = std::panic::catch_unwind(|| {
      let Some(wrap) = SYMBOLS.get().and_then(|s| s.text.node_wrap.as_ref()) else {
         return;
      };
      let Some(mut row_div) = crate::gpui::h_row(0.0, false) else {
         return;
      };
      let mut with_kids = crate::gpui::RawDiv::zeroed();
      // SAFETY: `div_children` moves `row_div` and `children` (`Vec<AnyElement>`)
      // into `with_kids`.
      unsafe { (wrap.div_children)(&raw mut with_kids, &raw mut row_div, children) };
      crate::gpui::write_any(with_kids, sret);
   });
   sret
}

fn append_icons(
   mut node: *mut c_void,
   symbols: &Symbols,
   message_id: u64,
   icons: Vec<(&'static str, Option<u32>, Option<String>)>,
) -> *mut c_void {
   for (idx, (path, color, tooltip)) in icons.into_iter().enumerate() {
      let mut leaf = [0u64; LEAF_WORDS];
      let leaf = leaf.as_mut_ptr().cast::<u8>();
      // SAFETY: `leaf` has room for the node SVG leaf; Discord copies `path`
      // into its own string, and `push_svg` moves the leaf into the node and
      // returns the node's handle, which may be a fresh clone.
      unsafe {
         (symbols.svg_new)(leaf, path.as_ptr(), path.len(), ICON_SIZE);
         if let Some(argb) = color {
            leaf.add(symbols.svg_color).cast::<u32>().write_unaligned(1);
            leaf
               .add(symbols.svg_color + 4)
               .cast::<u32>()
               .write_unaligned(accessories::argb_to_rgba(argb));
         }
         if let (Some(tip), Some(w)) = (tooltip, symbols.text.node_wrap.as_ref()) {
            let mut wrap = (symbols.text.node_new)();
            if !wrap.is_null() {
               if let Some(set_inline) = symbols.text.set_inline {
                  wrap = set_inline(wrap, 1);
               }
               wrap = (symbols.push_svg)(wrap, leaf);
               let id_str = format!("sunbird-hdr-icon-{message_id}-{idx}");
               let token = register_tooltip(id_str, tip);
               if let Some(rc_ptr) = crate::gpui::alloc_rc_u64(token) {
                  let node_data = (w.make_mut)(&raw mut wrap);
                  let inter = (w.interactivity_mut)(node_data);
                  let slot = inter.add(w.slot_offset);
                  (w.drop_slot)(slot);
                  slot
                     .cast::<*mut crate::gpui::RcInner>()
                     .write_unaligned(rc_ptr);
                  slot
                     .add(8)
                     .cast::<*const crate::gpui::RcFnVtbl>()
                     .write_unaligned(&raw const WRAP_VTBL);
               }
               node = (symbols.child_node)(node, wrap);
            }
         } else {
            node = (symbols.push_svg)(node, leaf);
         }
      }
      if node.is_null() {
         break;
      }
   }
   node
}

/// Appends one inline text span to `node` styled like Discord's timestamp.
fn append_text_span(
   node: *mut c_void,
   symbols: &Symbols,
   text: &str,
   color: Option<u32>,
) -> *mut c_void {
   let t = &symbols.text;
   let rgba = accessories::argb_to_rgba(color.unwrap_or(DEFAULT_TEXT_COLOR));
   // SAFETY: calls Discord's own `Rc<Node>` constructors and style setters
   // decoded from the header builder; `shared_str_new` copies `text` into a
   // Discord-owned `SharedString` inside `child`, and `push_child` +
   // `child_node` move ownership into `node`.
   unsafe {
      let mut span = (t.node_new)();
      if span.is_null() {
         return node;
      }
      if let Some(set_inline) = t.set_inline {
         span = set_inline(span, 1);
         if span.is_null() {
            return node;
         }
      }
      if let Some(margin_left) = t.margin_left {
         span = margin_left(span, TEXT_MARGIN_LEFT);
         if span.is_null() {
            return node;
         }
      }
      if let Some((set_typography, variant)) = t.typography {
         span = set_typography(span, variant);
         if span.is_null() {
            return node;
         }
      }
      if let Some(set_text_color) = t.text_color {
         span = set_text_color(span, rgba);
         if span.is_null() {
            return node;
         }
      }
      let mut child = NodeChildText {
         tag:  t.text_tag,
         _pad: 0,
         text: [0; 24],
      };
      (t.shared_str_new)(child.text.as_mut_ptr(), text.as_ptr(), text.len());
      span = (t.push_child)(span, &raw const child, t.push_impl as *const c_void);
      if span.is_null() {
         return node;
      }
      (symbols.child_node)(node, span)
   }
}

/// Appends each rendered item as SVG icons when present, otherwise as an
/// inline styled text span.
fn append_items(
   mut node: *mut c_void,
   symbols: &Symbols,
   message_id: u64,
   items: Vec<accessories::RenderedAccessory>,
) -> *mut c_void {
   for item in items {
      if !item.icons.is_empty() {
         node = append_icons(node, symbols, message_id, item.icons);
      } else if !item.text.is_empty() {
         node = append_text_span(node, symbols, &item.text, item.color);
      }
      if node.is_null() {
         break;
      }
   }
   node
}

/// `child_node` adding the name wrapper, then the decorations' icons or text.
/// The island hands it what the builder's frame slots are addressed from as
/// `frame`.
unsafe extern "C" fn name_detour<const SITE: usize>(
   node: *mut c_void,
   child: *mut c_void,
   frame: *const u8,
) -> *mut c_void {
   let Some(symbols) = SYMBOLS.get() else {
      return node;
   };
   // SAFETY: forwards `child_node`'s own arguments.
   let node = unsafe { (symbols.child_node)(node, child) };
   if !HEADERS.active() || node.is_null() || frame.is_null() {
      return node;
   }
   let Ok((message_id, items)) = std::panic::catch_unwind(|| {
      let id = message_id_at(&symbols.slots, SITE, frame);
      (id, items_for_message(id))
   }) else {
      return node;
   };
   if items.is_empty() {
      return node;
   }
   append_items(node, symbols, message_id, items)
}

/// Timestamp attach call (`child_node` or `child_node_opt`), followed by
/// `addMessageAccessory({ placement: "header" })` items inline after the
/// timestamp.
unsafe extern "C" fn time_detour<const SITE: usize>(
   node: *mut c_void,
   child: *mut c_void,
   frame: *const u8,
) -> *mut c_void {
   let Some(symbols) = SYMBOLS.get() else {
      return node;
   };
   let Some(&orig) = symbols.time_callees.get(SITE) else {
      return node;
   };
   // SAFETY: forwards the timestamp attach call's own arguments.
   let node = unsafe { orig(node, child) };
   if child.is_null() || !accessories::active() || node.is_null() || frame.is_null() {
      return node;
   }
   let Ok((message_id, items)) = std::panic::catch_unwind(|| {
      let message_id = message_id_at(&symbols.time_slots, SITE, frame);
      let items = if message_id < MIN_SNOWFLAKE {
         Vec::new()
      } else {
         accessories::lookup_cached_header(message_id)
      };
      (message_id, items)
   }) else {
      return node;
   };
   if items.is_empty() {
      return node;
   }
   append_items(node, symbols, message_id, items)
}

/// Message header decorations on macOS arm64
/// ([`phoenix_sigs::macos::message_header`]).
#[cfg(arm64_desktop)]
pub mod arm64 {
   use std::{
      cell::Cell,
      ffi::c_void,
      sync::OnceLock,
   };

   use phoenix_hook::image::{
      Image,
      sret_caller,
   };

   use super::{
      ChildNodeFn,
      HEADERS,
      LEAF_WORDS,
      PushSvgFn,
      SvgNewFn,
      accessories,
      append_icons,
      icons_for_message,
   };

   type NameProducerFn = unsafe extern "C" fn(
      usize,
      usize,
      usize,
      usize,
      usize,
      usize,
      usize,
      usize,
      f64,
      f64,
      f64,
      f64,
      f64,
      f64,
      f64,
      f64,
      usize,
      usize,
      usize,
      usize,
      usize,
      usize,
      usize,
      usize,
   ) -> *mut c_void;

   struct Symbols {
      orig_name:  NameProducerFn,
      orig_child: ChildNodeFn,
      svg_new:    SvgNewFn,
      push_svg:   PushSvgFn,
      svg_color:  usize,
   }

   static SYMBOLS: OnceLock<Symbols> = OnceLock::new();

   std::thread_local! {
      static LAST_NAME_NODE: Cell<usize> = const { Cell::new(0) };
   }

   /// Clears any pending name node so an unmatched row cannot leak its pointer
   /// into a later row's `child_node` call.
   pub fn clear_last_name_node() {
      LAST_NAME_NODE.set(0);
   }

   pub fn install(image: &Image<'static>) {
      let header = match phoenix_sigs::macos::message_header(image) {
         Ok(header) => header,
         Err(err) => {
            log::warn!("desktop headers: {err}, skipping");
            return;
         },
      };
      if header.svg.size > LEAF_WORDS * 8 {
         log::warn!(
            "desktop headers: the node SVG leaf is {:#x} bytes, skipping",
            header.svg.size
         );
         return;
      }
      let Some(svg_new_thunk) = sret_caller(header.svg.new) else {
         log::warn!("desktop headers: no memory for svg_new thunk");
         return;
      };
      // SAFETY: runs from `prepare` before Discord threads execute.
      let Some(orig_name) = (unsafe {
         crate::hook::<NameProducerFn>(
            image,
            header.name_producer,
            name_producer_detour as *const () as usize,
            "desktop headers: name producer hook failed",
         )
      }) else {
         return;
      };
      // SAFETY: runs from `prepare` before Discord threads execute.
      let Some(orig_child) = (unsafe {
         crate::hook::<ChildNodeFn>(
            image,
            header.child_node,
            child_node_detour as *const () as usize,
            "desktop headers: child_node hook failed",
         )
      }) else {
         return;
      };
      // SAFETY: `sret_caller` thunk and `push_svg` match Discord's signatures.
      let symbols = unsafe {
         Symbols {
            orig_name,
            orig_child,
            svg_new: std::mem::transmute::<usize, SvgNewFn>(svg_new_thunk),
            push_svg: std::mem::transmute::<usize, PushSvgFn>(header.svg.push),
            svg_color: header.svg.color,
         }
      };
      let _ = SYMBOLS.set(symbols);
      log::info!(
         "desktop headers: hooked name @ {:#x} and child_node @ {:#x}",
         header.name_producer,
         header.child_node
      );
   }

   #[allow(clippy::too_many_arguments)]
   unsafe extern "C" fn name_producer_detour(
      a0: usize,
      a1: usize,
      a2: usize,
      a3: usize,
      a4: usize,
      a5: usize,
      a6: usize,
      a7: usize,
      f0: f64,
      f1: f64,
      f2: f64,
      f3: f64,
      f4: f64,
      f5: f64,
      f6: f64,
      f7: f64,
      s0: usize,
      s1: usize,
      s2: usize,
      s3: usize,
      s4: usize,
      s5: usize,
      s6: usize,
      s7: usize,
   ) -> *mut c_void {
      let Some(symbols) = SYMBOLS.get() else {
         return std::ptr::null_mut();
      };
      // SAFETY: forwards every register and stack word to the original builder.
      let ret = unsafe {
         (symbols.orig_name)(
            a0, a1, a2, a3, a4, a5, a6, a7, f0, f1, f2, f3, f4, f5, f6, f7, s0, s1, s2, s3, s4, s5,
            s6, s7,
         )
      };
      if HEADERS.active() && !ret.is_null() {
         LAST_NAME_NODE.set(ret as usize);
      }
      ret
   }

   unsafe extern "C" fn child_node_detour(node: *mut c_void, child: *mut c_void) -> *mut c_void {
      let Some(symbols) = SYMBOLS.get() else {
         return node;
      };
      // SAFETY: forwards `child_node`'s own arguments.
      let node = unsafe { (symbols.orig_child)(node, child) };
      let last = LAST_NAME_NODE.get();
      if last == 0 || child as usize != last {
         return node;
      }
      LAST_NAME_NODE.set(0);
      if !HEADERS.active() || node.is_null() {
         return node;
      }
      let message_id = accessories::current_rendering_message_id();
      let Ok(icons) = std::panic::catch_unwind(|| icons_for_message(message_id)) else {
         return node;
      };
      append_icons(
         node,
         symbols.svg_new,
         symbols.push_svg,
         symbols.svg_color,
         icons,
      )
   }
}
