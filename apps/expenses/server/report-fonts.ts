/**
 * The report's bundled fonts (IBM Plex Sans + IBM Plex Sans Hebrew, SIL Open
 * Font License, copied from @fontsource into assets/report-fonts) inlined as `data:` URLs: the PDF renderer
 * never fetches anything, and the result does not depend on the fonts of
 * the machine that prints it. Read once per process.
 */
import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** The font files, copied from @fontsource (SIL OFL 1.1, licences beside them) into the app: read from its directory. */
const DIR = join(process.cwd(), "assets", "report-fonts");

const FACES: { family: string; pkg: string; file: string; weight: number; range: string }[] = [];
for (const weight of [400, 500, 600]) {
  FACES.push(
    { family: "IBM Plex Sans", pkg: "@fontsource/ibm-plex-sans", file: `ibm-plex-sans-latin-${weight}-normal.woff2`, weight, range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
    { family: "IBM Plex Sans", pkg: "@fontsource/ibm-plex-sans", file: `ibm-plex-sans-latin-ext-${weight}-normal.woff2`, weight, range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF" },
    { family: "IBM Plex Sans Hebrew", pkg: "@fontsource/ibm-plex-sans-hebrew", file: `ibm-plex-sans-hebrew-hebrew-${weight}-normal.woff2`, weight, range: "U+0307-0308, U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F" },
    { family: "IBM Plex Sans Hebrew", pkg: "@fontsource/ibm-plex-sans-hebrew", file: `ibm-plex-sans-hebrew-latin-${weight}-normal.woff2`, weight, range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD" },
  );
}

let cached: Promise<string> | null = null;

/** `@font-face` rules with the font files inlined. */
export function reportFontCss(): Promise<string> {
  cached ??= Promise.all(
    FACES.map(async (f) => {
      const bytes = await readFile(join(DIR, f.file));
      return `@font-face{font-family:"${f.family}";font-style:normal;font-weight:${f.weight};font-display:block;src:url(data:font/woff2;base64,${bytes.toString("base64")}) format("woff2");unicode-range:${f.range};}`;
    }),
  ).then((rules) => rules.join(""));
  return cached;
}
