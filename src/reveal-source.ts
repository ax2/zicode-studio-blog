// Setting an off-screen selection alone does not scroll a textarea in WebView2.
// Measure the wrapped prefix in a hidden copy without editing the draft or its undo stack.
export function revealSource(text: HTMLTextAreaElement, start: number, end: number) {
  text.focus();
  text.setSelectionRange(start, end, "forward");
  if (text.scrollHeight > text.clientHeight) {
    const mirror = text.cloneNode(false) as HTMLTextAreaElement;
    mirror.className = "blog-source-measure";
    mirror.setAttribute("aria-hidden", "true");
    mirror.style.width = getComputedStyle(text).width;
    mirror.value = text.value.slice(0, start);
    text.after(mirror);
    text.scrollTop = mirror.scrollHeight - text.clientHeight / 2;
    mirror.remove();
  }
  text.scrollIntoView?.({ block: "center" });
}
