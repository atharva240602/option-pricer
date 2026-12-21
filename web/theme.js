// Light (cream) / dark (black) theme. Loaded in <head> so the saved choice is
// applied before first paint. Colours live in styles.css under [data-theme].
(function () {
  const root = document.documentElement;
  const saved = () => { try { return localStorage.getItem("theme"); } catch { return null; } };
  const apply = (theme) => {
    root.dataset.theme = theme;
    const next = theme === "dark" ? "light" : "dark";
    const b = document.getElementById("theme-toggle");
    if (b) { b.textContent = next === "dark" ? "Dark" : "Light"; b.setAttribute("aria-label", `Switch to ${next} theme`); }
    window.dispatchEvent(new Event("themechange")); // canvases redraw
  };
  apply(saved() === "dark" ? "dark" : "light");
  document.addEventListener("DOMContentLoaded", () => {
    apply(root.dataset.theme);
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem("theme", next); } catch {}
      apply(next);
    });
  });
})();
