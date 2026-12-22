/** Criação de elementos sem innerHTML: título, letra e acorde vêm de PDF e nunca viram HTML. */
type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  apply(e, props); e.append(...children.flat().filter((c): c is Node | string => !!c));
  return e;
}
export function s(tag: string, props: Props = {}, ...children: (Child | Child[])[]): SVGElement {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  apply(e, props); e.append(...children.flat().filter((c): c is Node | string => !!c));
  return e;
}
function apply(e: Element, props: Props): void {
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'value') (e as HTMLInputElement).value = String(v);
    else e.setAttribute(k, v === true ? '' : String(v));
  }
}
export const $ = (id: string): HTMLElement => document.getElementById(id)!;
