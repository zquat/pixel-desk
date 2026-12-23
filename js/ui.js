export const $ = (id) => document.getElementById(id);
export const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.attrs || {})) e.setAttribute(k, v);
  e.append(...kids.filter((k) => k != null));
  return e;
};
let timer;
export function toast(text, ms = 3200) {
  const t = $("toast");
  t.textContent = text; t.hidden = false;
  clearTimeout(timer); timer = setTimeout(() => { t.hidden = true; }, ms);
}
// Shows a dialog. buttons: [label, value, isMain]. Resolves to { value, form } ("" = closed).
export function ask(title, body, buttons, check) {
  const d = $("dialog"), form = d.querySelector("form"), err = el("p", { className: "err" });
  return new Promise((done) => {
    let value = "";
    const finish = () => { d.onclose = null; if (d.open) d.close(); done({ value, form }); };
    form.replaceChildren(el("h2", { textContent: title }), ...body, err, el("div", { className: "buttons" },
      ...buttons.map(([label, v, main]) => el("button", { type: main ? "submit" : "button", textContent: label, className: main ? "main" : "", onclick: main ? null : () => { value = v; finish(); } }))));
    form.onsubmit = (e) => {
      e.preventDefault();
      const wrong = check?.(form);
      if (wrong) { err.textContent = wrong; return; }
      value = buttons.find((b) => b[2])?.[1] ?? "";
      finish();
    };
    d.onclose = finish;
    d.showModal();
  });
}
export const field = (label, props) => el("label", {}, label, el("input", { autocomplete: "off", ...props }));
export const para = (text) => el("p", { textContent: text });
