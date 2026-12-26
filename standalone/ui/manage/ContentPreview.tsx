import { lexer, type Token, type Tokens } from "marked";
import { Fragment, type ReactNode } from "react";
import { l } from "../api";
import { validLink } from "./ContentTargets";
import type { StaticPage } from "./types";

// A local reading preview. Never mount raw HTML, navigate the editor or fetch external media.
function pieces(tokens: Token[], depth = 0): ReactNode {
  return tokens.map((token, index) => {
    const children = () => "tokens" in token && token.tokens ? pieces(token.tokens, depth + 1) : token.raw;
    if (depth > 20) return token.raw;
    switch (token.type) {
      case "space": case "def": return null;
      case "hr": return <hr key={index} />;
      case "br": return <br key={index} />;
      case "heading": return token.depth < 3 ? <h3 key={index}>{children()}</h3> : <h4 key={index}>{children()}</h4>;
      case "paragraph": return <p key={index}>{children()}</p>;
      case "blockquote": return <blockquote key={index}>{children()}</blockquote>;
      case "list": {
        const List = token.ordered ? "ol" : "ul";
        return <List key={index}>{token.items.map((item: Tokens.ListItem, i: number) =>
          <li key={i}>{pieces(item.tokens, depth + 1)}</li>)}</List>;
      }
      case "strong": return <strong key={index}>{children()}</strong>;
      case "em": return <em key={index}>{children()}</em>;
      case "del": return <del key={index}>{children()}</del>;
      case "code": return <pre key={index}><code>{token.text}</code></pre>;
      case "codespan": return <code key={index}>{token.text}</code>;
      case "link": return validLink(token.href)
        ? <span className="cs-link" title={token.href} key={index}>{children()}</span>
        : <Fragment key={index}>{children()}</Fragment>;
      case "image": return <small key={index}>[{token.text || l("图片", "Image")}]</small>;
      case "escape": return token.text;
      case "text": return token.tokens ? <Fragment key={index}>{children()}</Fragment> : token.text;
      default: return token.raw;
    }
  });
}

export function ContentPreview({ page, plain }: { page: StaticPage; plain: boolean }) {
  let body: ReactNode = page.body;
  if (!plain) {
    try { body = pieces(lexer(page.body)); }
    catch { body = <pre>{page.body}</pre>; }
  }
  return <article className="cs-reader" aria-label={l("页面预览", "Page preview")}>
    <h2>{page.title}</h2>
    {page.description && <p className="cs-deck">{page.description}</p>}
    {plain ? <div className="cs-plain">{body}</div> : body}
    {!page.body && <small>{l("页面还没有正文", "This page has no body yet")}</small>}
  </article>;
}
