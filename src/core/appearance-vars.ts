/**
 * THE APPEARANCE → CSS VARIABLE MAPPING, shared by the server (app/layout.tsx
 * via src/server/theme-boot.ts puts it on <html> for the first paint) and
 * the client provider (components/settings/appearance.tsx applies every
 * live change). Pure and browser-safe. One mapping on both sides, so the
 * first frame already honors every appearance knob (text width included)
 * rather than showing the stylesheet defaults until hydration.
 */

import { FACTORY_SETTINGS, TEXT_WIDTH_SIZES, type AppearanceSettings } from "./settings.ts";
import { resolveExpandByDefault } from "./settings-resolution.ts";
import { effectiveColors, themeVars, type Theme } from "./themes.ts";

/** The resolved, fully-concrete appearance view (delta + factory merged). */
export function resolveAppearance(delta: AppearanceSettings | undefined) {
	const f = FACTORY_SETTINGS.appearance;
	return {
		theme: delta?.theme ?? f.theme,
		background: delta?.background ?? f.background,
		colors: delta?.colors ?? f.colors,
		fontFamily: delta?.fontFamily ?? f.fontFamily,
		proseFontSize: delta?.proseFontSize ?? f.proseFontSize,
		codeLigatures: delta?.codeLigatures ?? f.codeLigatures,
		sessionNameSerif: delta?.sessionNameSerif ?? f.sessionNameSerif,
		compactSessionList: delta?.compactSessionList ?? f.compactSessionList,
		transcriptMaxWidth: delta?.transcriptMaxWidth ?? f.transcriptMaxWidth,
		adaptiveQuestions: delta?.adaptiveQuestions ?? f.adaptiveQuestions,
		textWidth: delta?.textWidth ?? f.textWidth,
		constrainMedia: delta?.constrainMedia ?? f.constrainMedia,
		mdRendering: {
			headingWeight: delta?.mdRendering?.headingWeight ?? f.mdRendering.headingWeight,
			boldColor: delta?.mdRendering?.boldColor ?? f.mdRendering.boldColor,
			italicColor: delta?.mdRendering?.italicColor ?? f.mdRendering.italicColor,
		},
		expandByDefault: resolveExpandByDefault(delta?.expandByDefault),
	};
}

/** The resolved appearance view. */
export type ResolvedAppearance = ReturnType<typeof resolveAppearance>;

/** Reading fonts the app ships itself (next/font in app/layout.tsx), by
 *  family name → the CSS variable carrying the bundled face. They work
 *  without being installed: an installed copy wins by name, the bundled
 *  one fills in otherwise. Exported for the font menu and tests. */
export const BUNDLED_READING_FONTS: Readonly<Record<string, string>> = {
	"JetBrains Mono": "var(--font-jetbrains)",
};

/** THE mapping: resolved appearance + active theme → the CSS variables to
 *  set on <html>. Colors: the theme with every override applied
 *  (core/themes.ts effectiveColors → themeVars). Type knobs: absent
 *  entries leave the stylesheet value in place. Pure — exported for tests. */
export function appearanceVars(
	a: ResolvedAppearance,
	theme: Theme,
): Record<string, string> {
	const vars: Record<string, string> = themeVars(effectiveColors(theme, a), theme.mode);
	if (a.fontFamily !== null) {
		const bundled = BUNDLED_READING_FONTS[a.fontFamily];
		vars["--font-prose"] = `"${a.fontFamily}", ${bundled ? `${bundled}, ` : ""}var(--font-sans3), ui-sans-serif, system-ui, sans-serif`;
	}
	// The ONE documented reading-size variable (typography round 4): prose,
	// inputs, and session titles all read it, so one setProperty moves them.
	vars["--lh-prose-size"] = `${a.proseFontSize}px`;
	// Code surfaces opt in to this token; never change prose or UI shaping.
	// "normal" permits the font's behavior rather than forcing glyph joining.
	vars["--lh-code-ligatures"] = a.codeLigatures ? "normal" : "none";
	// Session names: CMU Serif by default; the toggle swaps the title font
	// to the prose family — covers chat.tsx + new-session.tsx titles with
	// zero component edits (they use the .font-title utility).
	if (!a.sessionNameSerif) vars["--font-title"] = "var(--font-prose)";
	// The session transcript's maximum width (rem). Absent = Full: the
	// stylesheet's `none` returns, exactly today's full-width column.
	if (a.transcriptMaxWidth !== null) vars["--lh-transcript-max"] = `${a.transcriptMaxWidth}rem`;
	// The chat measure: text centers at --lh-text-max. Media nested in a
	// narrowed text block breaks out to the transcript column (100cqi of the
	// column's inline-size container) unless media is constrained too.
	const textMax = TEXT_WIDTH_SIZES[a.textWidth];
	vars["--lh-text-max"] = textMax;
	vars["--lh-media-max"] = a.constrainMedia ? textMax : "100%";
	vars["--lh-media-span"] = a.constrainMedia ? "100%" : "100cqi";
	vars["--lh-media-outset"] = a.constrainMedia ? "0px" : "calc(50% - 50cqi)";
	// Broken-out tables hug their cells, so they center on the text's axis;
	// inside the text they stay left-aligned with it.
	vars["--lh-media-table-inset"] = a.constrainMedia || a.textWidth === "full" ? "0px" : "auto";
	// Markdown heading weight (the emphasis inks ride the theme colors).
	vars["--lh-heading-weight"] = String(a.mdRendering.headingWeight);
	return vars;
}
