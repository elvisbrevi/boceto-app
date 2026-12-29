export const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!

type Child = Node | string | false | null | undefined

/** Creates an element; in `props`, `onclick` and the like are functions and the rest are properties or aria-/data- attributes. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & { style?: string; [attribute: `${'aria' | 'data'}-${string}`]: string | boolean | undefined } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'style' || k.includes('-')) {
      if (v !== undefined) e.setAttribute(k, String(v))
    } else Object.assign(e, { [k]: v })
  }
  e.append(...children.filter((h): h is Node | string => !!h))
  return e
}

export function icon(name: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  const use = document.createElementNS(NS, 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.append(use)
  return svg
}

export function button(name: string, label: string, onclick: () => void, extra: { disabled?: boolean; 'aria-pressed'?: boolean; className?: string } = {}) {
  return el('button', { type: 'button', className: 'icon', 'aria-label': label, title: label, onclick, ...extra }, icon(name))
}

/** Opens the page dialog; resolves with whatever is passed to `close`, or null if dismissed. */
export function dialog<T>(build: (close: (v: T) => void) => HTMLElement[]): Promise<T | null> {
  const d = $<HTMLDialogElement>('#dialog')
  return new Promise((ok) => {
    let value: T | null = null
    d.replaceChildren(
      ...build((v) => {
        value = v
        d.close()
      }),
    )
    d.onclick = (e) => {
      if (e.target === d) d.close()
    }
    d.onclose = () => ok(value)
    d.showModal()
  })
}

const cancel = () => el('button', { type: 'button', onclick: () => $<HTMLDialogElement>('#dialog').close() }, 'Cancel')

export function askText(title: string, current: string, multiline = false): Promise<string | null> {
  return dialog((close) => {
    const field = multiline ? el('textarea', { rows: 3, value: current }) : el('input', { type: 'text', value: current, maxLength: 80 })
    field.setAttribute('aria-label', title)
    field.autofocus = true
    const accept = () => close(field.value.trim())
    const form = el(
      'form',
      {
        onsubmit: (e: Event) => {
          e.preventDefault()
          accept()
        },
      },
      el('h2', {}, title),
      field,
      el('div', { className: 'buttons' }, cancel(), el('button', { type: 'submit', className: 'primary' }, 'Done')),
    )
    return [form]
  })
}

export async function confirm(title: string, detail: string, action: string): Promise<boolean> {
  const r = await dialog<true>((close) => [
    el('h2', {}, title),
    el('p', {}, detail),
    el('div', { className: 'buttons' }, cancel(), el('button', { type: 'button', className: 'danger', onclick: () => close(true) }, action)),
  ])
  return r === true
}
