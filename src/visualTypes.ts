export type Action = "heading" | "bold" | "italic" | "list" | "code" | "table" | "link" | "image";

export interface VisualOptions {
  label: string;
  unavailable: string;
  image(path: string): string | File | undefined;
  changed(markdown: string): void;
  failed(): void;
}

export interface VisualEditor {
  update(disabled: boolean): void;
  selected(): string;
  format(action: Action, url?: string, text?: string): void;
  destroy(): Promise<void>;
}
