const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** Brand colors arrive from the engine. Only plain hex values reach a style attribute. */
export function safeColor(value: string | undefined, fallback: string): string {
  return value && HEX_COLOR.test(value) ? value : fallback;
}

export function brandInitials(displayName: string): string {
  const letters = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
  return letters || "?";
}
