export type IcsProperty = { parameters: string; value: string };

/** Name, parameters and value; a quoted parameter may hold a colon of its own. */
const CONTENT_LINE_PATTERN = /^([^:;]+)((?:;(?:"[^"]*"|[^":])*)?):([\s\S]*)$/;

export function unfoldIcsLines(content: string): string[] {
  return content
    .replace(/\r\n[ \t]/g, "")
    .replace(/\n[ \t]/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/** The first property with this name, its value as the file escapes it. */
export function findIcsProperty(lines: readonly string[], name: string): IcsProperty | null {
  const prefix = name.toUpperCase();
  for (const line of lines) {
    const match = line.match(CONTENT_LINE_PATTERN);
    if (match?.[1]?.toUpperCase() === prefix) return { parameters: match[2] ?? "", value: match[3] ?? "" };
  }
  return null;
}

/** The lines inside each component with this name; one that never ends runs to the end of the file. */
export function readIcsComponents(lines: readonly string[], name: string): string[][] {
  const begin = `BEGIN:${name.toUpperCase()}`;
  const end = `END:${name.toUpperCase()}`;
  const components: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (!current && upper === begin) {
      current = [];
      components.push(current);
    } else if (upper === end) {
      current = null;
    } else {
      current?.push(line);
    }
  }
  return components;
}
