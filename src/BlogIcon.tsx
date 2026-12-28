const paths = {
  articles: "M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6",
  draft: "M13 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7 M8 16l1-4L18.5 2.5a2.1 2.1 0 0 1 3 3L12 15z M16.3 4.7l3 3",
  sync: "M20 10A8 8 0 0 0 6.5 6L4 8.5 M4 4v5h5 M4 14a8 8 0 0 0 13.5 4L20 15.5 M20 20v-5h-5",
  tag: "M3 4a1 1 0 0 1 1-1h8l9 9-9 9-9-9z M7 8a1 1 0 1 0 2 0 1 1 0 1 0-2 0",
  image: "M5 3.5h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z M3 17l5-5 3.5 3.5 4.5-6 5 6 M7 8a1 1 0 1 0 2 0 1 1 0 1 0-2 0",
  send: "M3 10.5L21 3l-7 18-3.5-7z M10.5 14 21 3",
  publish: "M12 16V3 M6.5 8.5 12 3l5.5 5.5 M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5",
  tools: "M4 7h6 M14 7h6 M4 17h10 M18 17h2 M12 4v6 M16 14v6",
  settings: "M9 4.8 10 2h4l1 2.8 2 .9 2.9-.8 2 3.4-2.1 2.2v3l2.1 2.2-2 3.4-2.9-.8-2 .9-1 2.8h-4l-1-2.8-2-.9-2.9.8-2-3.4 2.1-2.2v-3L2.1 8.3l2-3.4 2.9.8z M8.7 12a3.3 3.3 0 1 0 6.6 0 3.3 3.3 0 1 0-6.6 0",
  down: "M6 9l6 6 6-6", right: "M9 6l6 6-6 6", back: "M20 12H4m7-7-7 7 7 7",
  add: "M12 5v14M5 12h14", close: "M5 5l14 14 M5 19 19 5",
  check: "m5 12 4.5 4.5L19 7", checks: "M2 12l4 4L16 5M10 14l3 3L22 7",
  search: "M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0M15.5 15.5 21 21",
  preview: "M2 12c5-10 15-10 20 0-5 10-15 10-20 0Z M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  folder: "M2.5 6a2 2 0 0 1 2-2H10l2 3h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2Z",
  calendar: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M8 14h2m3 0h3",
  star: "M12 2.5 15 9l7 1-5 5 1.2 6.5L12 18l-6.2 3.5L7 15l-5-5 7-1z",
  moon: "M20.7 14A9.2 9.2 0 0 1 10 3.2 9.2 9.2 0 1 0 20.7 14Z",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1 M7.5 12a4.5 4.5 0 1 0 9 0 4.5 4.5 0 0 0-9 0",
  globe: "M2.5 12a9.5 9.5 0 1 0 19 0 9.5 9.5 0 1 0-19 0 M2.5 12h19 M12 2.5c-5 5-5 14 0 19 5-5 5-14 0-19Z",
  focus: "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
  shrink: "M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6",
  menu: "M3 6h18M3 12h18M3 18h18", sort: "M3 5h12M3 11h9M3 17h6M17 9v11m-4-4 4 4 4-4",
  heading: "M4 5v14M14 5v14M4 12h10M17 14q0-2 2-2 3 0 1 3l-3 4h5",
  bold: "M6 4h7.5a4 4 0 0 1 0 8H6zM6 12h8a4 4 0 1 1 0 8H6z",
  italic: "M10 4h9M5 20h9M14.5 4l-5 16", list: "M9 6h12M9 12h12M9 18h12M4 6h.2M4 12h.2M4 18h.2",
  link: "M9.5 14.5l5-5 M7 10l-2.5 2.5a5 5 0 1 0 7 7L14 17 M10 7l2.5-2.5a5 5 0 1 1 7 7L17 14",
  table: "M3 4h18v16H3zM3 10h18M3 15h18M10 10v10",
  code: "M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16", copy: "M8 8h13v13H8zM15 5V3H3v12h2",
  book: "M12 6C8 3 6 3 2 4v15c4-1 6-1 10 2 4-3 6-3 10-2V4c-4-1-6-1-10 2zM12 6v15",
  cloud: "M6 18a4.5 4.5 0 1 1-.4-9A6.5 6.5 0 0 1 18 8.5 4.8 4.8 0 0 1 18 18H6 M9 12l2 2 4-4",
  history: "M3 11a9 9 0 1 1 2.5 7M3 5v6h6M12 7v6l3 2",
  panel: "M3 4H21V20H3z M10 4v16", alert: "M12 3 2 21h20zM12 9v5m0 3v.1",
  pin: "M7 3h10l-1 7 3 4H5l3-4zM12 14v7",
  save: "M4 3h12l5 5v13H4zM8 3v6h7V3M8 21v-7h9v7",
};
export type SymbolName = keyof typeof paths;

export function Icon({ name, size = 18, solid = false }: { name: SymbolName; size?: number; solid?: boolean }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"
    strokeWidth={name === "bold" ? 2.6 : 1.7} fill={solid ? "currentColor" : "none"} aria-hidden="true" focusable="false">
    <path d={paths[name]} />
  </svg>;
}
