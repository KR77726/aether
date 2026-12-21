/**
 * Unified Power-Saving & Smart Window Occlusion Controller.
 * Evaluates visibility, focus, battery discharging state, and Win32 host occlusion probe,
 * with a 2s low-frequency recheck timer to self-heal swallowed focus events.
 */

export const OCCLUSION_POLL_INTERVAL_MS = 3000;
export const FOCUS_RECHECK_INTERVAL_MS = 2000;

/**
 * Pure priority evaluation of automatic pause reason.
 *
 * Priority:
 *  1. pauseOnHidden && hidden -> 'hidden'
 *  2. pauseOnBlur && !focused -> 'blur'
 *  3. pauseOnBattery && onBattery -> 'battery'
 *  4. pauseOnOccluded && hostOccluded -> 'occluded'
 *  5. otherwise -> ''
 *
 * @param {object} inputs
 * @returns {string}
 */
export function evaluatePauseReason(inputs = {}) {
  const settings = inputs.settings || {};
  if (settings.pauseOnHidden !== false && inputs.hidden === true) return 'hidden';
  if (settings.pauseOnBlur === true && inputs.focused === false) return 'blur';
  if (settings.pauseOnBattery !== false && inputs.onBattery === true) return 'battery';
  if (settings.pauseOnOccluded !== false && inputs.hostOccluded === true) return 'occluded';
  return '';
}

/**
 * Creates the runtime occlusion & power-saving controller.
 *
 * @param {object} opts
 * @param {object} opts.api
 * @param {() => object} opts.getSettings
 * @param {(state: object) => void} opts.onChange
 * @param {Document} [opts.doc]
 * @param {Window} [opts.win]
 * @param {Navigator} [opts.nav]
 */
export function createOcclusionController(opts = {}) {
  const api = opts.api || null;
  const getSettings = typeof opts.getSettings === 'function' ? opts.getSettings : () => ({});
  const onChange = typeof opts.onChange === 'function' ? opts.onChange : () => {};
  const doc = opts.doc !== undefined ? opts.doc : (typeof document !== 'undefined' ? document : null);
  const win = opts.win !== undefined ? opts.win : (typeof window !== 'undefined' ? window : null);
  const nav = opts.nav !== undefined ? opts.nav : (typeof navigator !== 'undefined' ? navigator : null);

  let started = false;
  let destroyed = false;

  let hidden = readHidden();
  let focused = readFocused();
  let onBattery = false;
  let hostOccluded = false;
  let hostReason = '';
  let currentReason = '';

  let recheckTimer = 0;
  let occlusionTimer = 0;
  let occlusionInFlight = false;
  let occlusionRepollQueued = false;
  let batteryRef = null;
  let batteryListener = null;

  function readHidden() {
    if (!doc) return false;
    if (typeof doc.visibilityState === 'string') return doc.visibilityState === 'hidden';
    return doc.hidden === true;
  }

  function readFocused() {
    if (!doc) return true;
    if (typeof doc.hasFocus === 'function') {
      try { return Boolean(doc.hasFocus()); } catch { return true; }
    }
    return true;
  }

  function snapshot() {
    return {
      paused: Boolean(currentReason),
      reason: currentReason,
      hidden,
      focused,
      onBattery,
      hostOccluded,
      hostReason,
    };
  }

  function recompute(forceEmit = false) {
    if (destroyed) return;
    const settings = getSettings() || {};
    if (settings.pauseOnOccluded === false && hostOccluded) {
      hostOccluded = false;
      hostReason = '';
    }
    const nextReason = evaluatePauseReason({
      settings,
      hidden,
      focused,
      onBattery,
      hostOccluded,
    });
    if (nextReason !== currentReason || forceEmit) {
      currentReason = nextReason;
      try {
        onChange(snapshot());
      } catch { /* ignore subscriber errors */ }
    }
  }

  function onVisibilityChange() {
    hidden = readHidden();
    if (!hidden) {
      focused = readFocused();
    } else {
      // Hidden already covers power saving; avoid stale occluded state when returning.
      hostOccluded = false;
      hostReason = '';
    }
    recompute();
    if (!hidden) pollHostOcclusion();
  }

  function onWindowBlur() {
    focused = false;
    recompute();
  }

  function onWindowFocus() {
    focused = true;
    hidden = readHidden();
    recompute();
    pollHostOcclusion();
  }

  function recheckSignals() {
    if (destroyed) return;
    const nextHidden = readHidden();
    const nextFocused = readFocused();
    if (nextHidden !== hidden || nextFocused !== focused) {
      hidden = nextHidden;
      focused = nextFocused;
    }
    recompute();
  }

  async function pollHostOcclusion() {
    if (destroyed || !api || typeof api.getOcclusion !== 'function') return;
    if (occlusionInFlight) {
      occlusionRepollQueued = true;
      return;
    }
    const settings = getSettings() || {};
    if (settings.enabled === false || settings.pauseOnOccluded === false) {
      if (hostOccluded) {
        hostOccluded = false;
        hostReason = '';
        recompute();
      }
      return;
    }
    // Only poll Win32 occlusion while page is visible.
    if (readHidden()) return;

    occlusionInFlight = true;
    occlusionRepollQueued = false;
    try {
      const res = await api.getOcclusion();
      if (destroyed) return;
      if (res && res.ok) {
        const nextOcc = res.occluded === true;
        const nextHostReason = String(res.reason || '');
        if (nextOcc !== hostOccluded || nextHostReason !== hostReason) {
          hostOccluded = nextOcc;
          hostReason = nextHostReason;
          recompute();
        }
      }
    } catch {
      // Transient probe error: keep previous state without throwing
    } finally {
      occlusionInFlight = false;
      if (occlusionRepollQueued && !destroyed) {
        occlusionRepollQueued = false;
        pollHostOcclusion();
      }
    }
  }

  function attachBattery() {
    if (!nav || typeof nav.getBattery !== 'function') return;
    try {
      Promise.resolve(nav.getBattery()).then((battery) => {
        if (destroyed || !battery) return;
        batteryRef = battery;
        onBattery = battery.charging === false;
        batteryListener = () => {
          if (destroyed) return;
          onBattery = battery.charging === false;
          recompute();
        };
        if (typeof battery.addEventListener === 'function') {
          battery.addEventListener('chargingchange', batteryListener);
        }
        recompute();
      }).catch(() => { /* Battery API unavailable */ });
    } catch { /* ignore */ }
  }

  function start() {
    if (started || destroyed) return snapshot();
    started = true;
    hidden = readHidden();
    focused = readFocused();

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('blur', onWindowBlur);
      win.addEventListener('focus', onWindowFocus);
    }

    attachBattery();

    recheckTimer = setInterval(recheckSignals, FOCUS_RECHECK_INTERVAL_MS);
    occlusionTimer = setInterval(pollHostOcclusion, OCCLUSION_POLL_INTERVAL_MS);

    recompute(true);
    pollHostOcclusion();
    return snapshot();
  }

  function refresh() {
    if (destroyed) return snapshot();
    hidden = readHidden();
    focused = readFocused();
    recompute();
    pollHostOcclusion();
    return snapshot();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (recheckTimer) {
      clearInterval(recheckTimer);
      recheckTimer = 0;
    }
    if (occlusionTimer) {
      clearInterval(occlusionTimer);
      occlusionTimer = 0;
    }
    if (doc && typeof doc.removeEventListener === 'function') {
      try { doc.removeEventListener('visibilitychange', onVisibilityChange); } catch { /* ignore */ }
    }
    if (win && typeof win.removeEventListener === 'function') {
      try { win.removeEventListener('blur', onWindowBlur); } catch { /* ignore */ }
      try { win.removeEventListener('focus', onWindowFocus); } catch { /* ignore */ }
    }
    if (batteryRef && batteryListener && typeof batteryRef.removeEventListener === 'function') {
      try { batteryRef.removeEventListener('chargingchange', batteryListener); } catch { /* ignore */ }
    }
    batteryRef = null;
    batteryListener = null;
  }

  return {
    start,
    refresh,
    getState: snapshot,
    destroy,
  };
}
