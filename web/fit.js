// Fit-to-screen. The app is laid out once, at DESIGN_W CSS pixels, and the
// whole page is zoomed to the window's width. A 1366 px laptop, a 1536 px
// laptop at 125 % and a 2560 px monitor all show the same layout, scaled.
// Phones (below MOBILE_W) are left to the responsive CSS instead.
//
// Loaded as a classic script in <head> so the zoom is set before first paint.
(function () {
  const DESIGN_W = 1360;   // the layout: 1320 px content + 2 × 20 px padding
  const MOBILE_W = 768;    // below this, no zoom: the mobile CSS takes over
  const MIN_Z = MOBILE_W / DESIGN_W, MAX_Z = 2.0; // every non-mobile window lays out >= DESIGN_W wide

  const root = document.documentElement;

  function fit() {
    // innerWidth is not changed by CSS zoom (clientWidth can be, which would
    // feed back into the zoom), so it is a stable measure of the window.
    const w = window.innerWidth;
    const z = w < MOBILE_W ? 1 : Math.min(MAX_Z, Math.max(MIN_Z, w / DESIGN_W));
    root.style.zoom = z === 1 ? "" : String(z);
    root.classList.toggle("fit", w >= MOBILE_W);
    // Viewport height in the page's own (zoomed) pixels, for sticky panels.
    root.style.setProperty("--vh", window.innerHeight / z + "px");
    window.fitZoom = z;
    window.fitDesignWidth = DESIGN_W;
  }

  fit();
  window.addEventListener("resize", fit);

  // Pointer position inside an element, in the element's own CSS pixels.
  // Correct with or without zoom, in every browser's zoom model.
  window.localPoint = function (el, e) {
    const r = el.getBoundingClientRect();
    const k = el.clientWidth ? el.clientWidth / r.width : 1;
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  // Canvas backing-store scale: device pixels per CSS pixel, zoom included,
  // so charts stay sharp when the page is zoomed.
  window.canvasScale = function (el) {
    const r = el.getBoundingClientRect();
    const z = el.clientWidth ? r.width / el.clientWidth : 1;
    return (window.devicePixelRatio || 1) * z;
  };
})();
