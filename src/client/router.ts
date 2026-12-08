export type Route =
  | { name: "home" }
  | { name: "guide"; slug: string }
  | { name: "verification" }
  | { name: "notfound" };

export function matchRoute(path: string): Route {
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/") return { name: "home" };
  if (p === "/verification") return { name: "verification" };
  const m = p.match(/^\/g\/([a-z0-9-]{2,40})$/);
  if (m) return { name: "guide", slug: m[1]! };
  return { name: "notfound" };
}

export function startRouter(onRoute: (r: Route) => void): { go(path: string): void } {
  const go = (path: string) => {
    history.pushState({}, "", path);
    onRoute(matchRoute(location.pathname));
    window.scrollTo(0, 0);
  };
  window.addEventListener("popstate", () => onRoute(matchRoute(location.pathname)));
  document.addEventListener("click", (e) => {
    const a = (e.target as Element | null)?.closest?.("a[data-link]") as HTMLAnchorElement | null;
    if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(a.getAttribute("href") ?? "/");
  });
  onRoute(matchRoute(location.pathname));
  return { go };
}
