//! Relative timestamp rounding override (`phoenix.ui.floorRelativeTimestamps`)
//! for Desktop Phoenix.
//!
//! `libdiscord`'s Moment-compatible relative-time bucketer (`intl/src/relative.rs`)
//! calls `f64::round` six times (for seconds, minutes, hours, days, months, and
//! years). Redirecting those six call sites through [`round_detour`] swaps
//! `round` for `floor` while enabled and forwards to Discord's own `round`
//! otherwise.

use std::sync::{
   OnceLock,
   atomic::{
      AtomicBool,
      Ordering,
   },
};

use phoenix_hook::image::Image;
use phoenix_sigs::desktop;

type RoundFn = unsafe extern "C" fn(f64) -> f64;

static FLOOR: AtomicBool = AtomicBool::new(false);
static ORIG_ROUND: OnceLock<RoundFn> = OnceLock::new();

/// Installs the six `call round` redirects inside `relative_bucket`, from
/// [`crate::prepare`].
pub fn install(image: &Image<'static>, ix: &crate::located::LazyIndex<'_>) {
   if !crate::X86_CODE {
      return;
   }
   let found = match crate::located::get("desktop::relative_time_rounding", || {
      desktop::relative_time_rounding(ix)
   }) {
      Ok(found) => found,
      Err(err) => {
         log::warn!("relative time: {err}, skipping");
         return;
      },
   };
   // SAFETY: decoded from Discord's six `f64::round` calls (`xmm0 -> xmm0`).
   let orig = unsafe { std::mem::transmute::<usize, RoundFn>(found.round) };
   let _ = ORIG_ROUND.set(orig);
   let detour = round_detour as *const () as usize;
   let mut hooked = 0usize;
   for site in found.sites {
      // SAFETY: runs from `prepare` before Discord threads execute; `round_detour`
      // matches `f64::round`'s exact `extern "C" fn(f64) -> f64` ABI on both
      // Win64 and System V.
      match unsafe { image.hook_call(site, &[], detour) } {
         Ok(target) if target == found.round => hooked += 1,
         Ok(target) => log::warn!("relative time: {site:#x} called {target:#x}"),
         Err(err) => log::warn!("relative time: hook @ {site:#x} failed: {err}"),
      }
   }
   if hooked > 0 {
      log::info!(
         "relative time: hooked {hooked} round calls in {:#x}",
         found.func
      );
   }
}

/// Switches relative timestamp rounding between `floor` (`true`) and Discord's
/// default `round` (`false`), and repaints open windows.
pub fn set_floor(enabled: bool) {
   if FLOOR.swap(enabled, Ordering::AcqRel) != enabled {
      crate::accessories::invalidate_discord_windows();
   }
}

unsafe extern "C" fn round_detour(x: f64) -> f64 {
   if FLOOR.load(Ordering::Relaxed) {
      return x.floor();
   }
   if let Some(&orig) = ORIG_ROUND.get() {
      // SAFETY: forwards to Discord's own `f64::round`.
      unsafe { orig(x) }
   } else {
      x.round()
   }
}
