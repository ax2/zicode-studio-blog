// Only the names below are copied to preview output. Browser and static previews
// rebuild attributes separately and never forward a fragment's original markup.
export const formatting = new Set(("p div section aside span figure figcaption strong b em i u del s mark sup sub small kbd " +
  "h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code table thead tbody tfoot tr th td dl dt dd").split(" "));
export const omit = new Set("script style button iframe object embed svg math template form textarea select video audio".split(" "));
