(() => {
  const bar = document.createElement("div");
  bar.id = "desktop-status";
  bar.className = "desktop-status";
  bar.setAttribute("role", "status");
  bar.textContent = "Desktop app · checking the practice server…";

  function placeBar() {
    const header = document.querySelector(".site-header");
    if (header && header.parentNode) header.parentNode.insertBefore(bar, header);
    else document.body.prepend(bar);
  }

  async function refresh() {
    try {
      const response = await fetch("/api/desktop-status", { cache: "no-store" });
      const data = await response.json();
      if (data?.ok) {
        bar.className = "desktop-status desktop-status--ok";
        bar.textContent = "Desktop app · connected to the shared practice records";
        return;
      }
      bar.className = "desktop-status desktop-status--blocked";
      bar.textContent = data?.error || "Desktop app · the practice server is not reachable on this network";
    } catch (_) {
      bar.className = "desktop-status desktop-status--blocked";
      bar.textContent = "Desktop app · the practice server is not reachable on this network";
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      placeBar();
      refresh();
    });
  } else {
    placeBar();
    refresh();
  }
  setInterval(refresh, 30000);
})();
