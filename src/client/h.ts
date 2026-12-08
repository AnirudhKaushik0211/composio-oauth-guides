// The only way the client builds DOM. Text always goes through textContent / text nodes; there is no innerHTML anywhere.
type Child = Node | string | null | undefined | false;
type Props = { class?: string; text?: string; attrs?: Record<string, string>; on?: Record<string, (e: Event) => void> };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
  for (const [k, fn] of Object.entries(props.on ?? {})) el.addEventListener(k, fn);
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

/** An external link. Only https URLs become anchors; anything else is plain text. */
export function safeLink(text: string, url: string, className?: string): Node {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" && !u.username && !u.password) {
      return h("a", { class: className, text, attrs: { href: u.toString(), rel: "noopener noreferrer", target: "_blank" } });
    }
  } catch {
    /* fall through */
  }
  return document.createTextNode(text);
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}
