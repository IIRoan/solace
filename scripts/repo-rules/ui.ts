import ts from "typescript";

import { type FileContext, type Rule, appSourceUnder, calleeName, find, hasSpreadAttributes, jsxAttribute, jsxTagName, matchLines, sourceUnder } from "./engine";

const WEB_UI = appSourceUnder(["apps/web/", "packages/ui/src/"], /\.tsx$/);
const NATIVE_UI = appSourceUnder(["apps/native-calendar/", "apps/native-mail/", "packages/native-core/src/"], /\.tsx$/);
const NATIVE_CODE = appSourceUnder(["apps/native-calendar/", "apps/native-mail/", "packages/native-core/src/"]);
const ALL_UI_CODE = appSourceUnder(["apps/web/", "packages/ui/src/", "apps/native-calendar/", "apps/native-mail/", "packages/native-core/src/"]);
const WEB_STYLES = sourceUnder(["apps/web/", "packages/ui/src/"], /\.css$/);

/** Files that define the palette itself: design tokens, theme providers, and the user-pickable event/label colors. */
const COLOR_SOURCES = /^(packages\/design-tokens\/|packages\/ui\/src\/styles\/|apps\/web\/app\/globals\.css$)|(^|\/)(theme|colors?|palette|tokens?)[^/]*\.(ts|tsx|css)$|(^|\/)app\.config\.ts$/;

/** HTML email templates and their previews must inline literal colors because mail clients ignore CSS variables. */
const EMAIL_TEMPLATES = /^(packages\/ui\/src\/components\/email\/|apps\/web\/app\/\(app\)\/debug\/mails\/)/;

const NON_INTERACTIVE = new Set(["div", "span", "li", "ul", "ol", "p", "img", "section", "article", "td", "tr", "label", "header", "footer", "main", "nav"]);

const RAW_PALETTE =
  /\b(?:[a-z-]+:)*(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide|shadow|decoration|placeholder|caret|accent)-(?:(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b|white\b|black\b(?!\/\d))/;

const LAYOUT_PROPERTIES = "width|height|min-width|min-height|max-width|max-height|top|left|right|bottom|inset|margin|padding|flex-basis|grid-template-columns|grid-template-rows|all";

const ICON_TAG = /(Icon|^Feather|^Ionicons|^MaterialIcons|^Lucide\w*)$/;

const textOf = (node: ts.JsxAttribute | undefined) => node?.initializer?.getText() ?? "";

const REANIMATED_ENTERING_PRESET = /^(FadeIn|SlideIn|ZoomIn|BounceIn|FlipIn|LightSpeedIn|PinwheelIn|RollIn|RotateIn|StretchIn)\w*$/;

function isFrameRequest(node: ts.CallExpression) {
  return /^(window\.)?requestAnimationFrame$/.test(node.expression.getText());
}

function containsFrameRequest(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && isFrameRequest(node)) return true;
  return ts.forEachChild(node, (child) => containsFrameRequest(child) || undefined) ?? false;
}

function onlyIconChildren(children: ts.NodeArray<ts.JsxChild>) {
  const meaningful = children.filter((child) => !(ts.isJsxText(child) && child.text.trim() === ""));
  return (
    meaningful.length > 0 &&
    meaningful.every((child) => ts.isJsxSelfClosingElement(child) && ICON_TAG.test(jsxTagName(child)) && !jsxAttribute(child, "aria-label"))
  );
}

const MODAL_CONTENT = /^(Dialog|Sheet|Drawer)Content$/;
const SELF_PADDED_SLOT = /^(Dialog|Sheet|Drawer)(Header|Footer)$/;
const TEXT_SLOT = /^(Dialog|Sheet|Drawer)(Title|Description)$/;
const INSET_CLASS = /(^|[\s"'`])(?:[\w-]+:)*px?-(?!0\b)[\w[]/;
const ZEROED_CLASS = /(^|[\s"'`])(?:[\w-]+:)*px?-0\b/;

/** Direct children of a modal content surface that would render flush against its edge. */
function flushModalChildren(children: ts.NodeArray<ts.JsxChild>, dialog: boolean): string[] {
  return children.flatMap((child) => {
    if (ts.isJsxFragment(child)) return flushModalChildren(child.children, dialog);
    if (!ts.isJsxElement(child) && !ts.isJsxSelfClosingElement(child)) return [];
    const opening = ts.isJsxElement(child) ? child.openingElement : child;
    const tag = jsxTagName(opening);
    const className = textOf(jsxAttribute(opening, "className"));
    const intrinsic = /^[a-z]/.test(tag);
    if (intrinsic && /display:\s*["']contents["']/.test(textOf(jsxAttribute(opening, "style")))) {
      return ts.isJsxElement(child) ? flushModalChildren(child.children, dialog) : [];
    }
    if (SELF_PADDED_SLOT.test(tag)) return ZEROED_CLASS.test(className) && !INSET_CLASS.test(className) ? [tag] : [];
    if (!TEXT_SLOT.test(tag) && !(dialog && intrinsic)) return [];
    return /\bsr-only\b/.test(className) || INSET_CLASS.test(className) ? [] : [tag];
  });
}

const HIGHLIGHT_CLASS = /(?:hover|focus-visible|has-focus-visible|aria-[\w[\]=-]+|data-[\w[\]=-]+):bg-/;
const ROUNDED_CLASS = /(^|[\s"'`])rounded(?:-|\b)/;
const SHARED_ROW_CLASS = /\b(?:[A-Z][A-Z_]*_)?ROW_CLASS\b/;
const SELECTION_PROP = /^(isSelected|selected|isActive|active|highlighted|isHighlighted|marked|aria-selected|aria-current)$/;
const LIST_GAP_CLASS = /(^|[\s"'`])(?:[\w-]+:)*(?:gap|gap-[xy]|space-[xy])-(?:[1-9][\d.]*|\[(?![0-3](?:\.\d+)?px\])[^\]]+\])(?![\w.])/;
const ROW_MARGIN_CLASS = /(^|[\s"'`])(?:[\w-]+:)*(?:m[xy]-(?:0\.5|[1-9])|m[bt]-[1-9])/;

/** A row that paints a rounded highlight on hover, focus or selection (directly or through a shared `*_ROW_CLASS`), or a component given a selection prop. */
function isHighlightRow(node: ts.JsxOpeningLikeElement) {
  const className = textOf(jsxAttribute(node, "className"));
  if (ROW_MARGIN_CLASS.test(className)) return false;
  if (SHARED_ROW_CLASS.test(className) || (HIGHLIGHT_CLASS.test(className) && ROUNDED_CLASS.test(className))) return true;
  return /^[A-Z]/.test(jsxTagName(node)) && node.attributes.properties.some((property) => ts.isJsxAttribute(property) && SELECTION_PROP.test(property.name.getText()));
}

/** The highlight row a `.map()` callback renders, looking through a fragment or plain wrappers such as `<li>`. */
function mappedRow(callback: ts.Expression): ts.JsxOpeningLikeElement | null {
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) return null;
  let body: ts.Node | undefined = ts.isBlock(callback.body) ? callback.body.statements.filter(ts.isReturnStatement).at(-1)?.expression : callback.body;
  for (let depth = 0; body && depth < 3; depth++) {
    while (ts.isParenthesizedExpression(body)) body = body.expression;
    if (ts.isJsxSelfClosingElement(body)) return isHighlightRow(body) ? body : null;
    if (ts.isJsxElement(body) && isHighlightRow(body.openingElement)) return body.openingElement;
    if (!ts.isJsxElement(body) && !ts.isJsxFragment(body)) return null;
    body = body.children.find((child) => ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child));
  }
  return null;
}

/** The nearest intrinsic element around a node, or null when a component owns the layout. */
function listContainer(node: ts.Node): ts.JsxOpeningElement | null {
  for (let current = node.parent; current; current = current.parent) {
    if (!ts.isJsxElement(current)) continue;
    return /^[a-z]/.test(jsxTagName(current.openingElement)) ? current.openingElement : null;
  }
  return null;
}

function hasAccessibleName(node: ts.JsxOpeningLikeElement, names: string[]) {
  return hasSpreadAttributes(node) || names.some((name) => jsxAttribute(node, name));
}

function classStrings(file: FileContext) {
  const strings: Array<{ text: string; line: number }> = [];
  const sourceFile = file.ast();
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && /^(className|class)$/.test(node.name.getText()) && node.initializer) {
      strings.push({ text: node.initializer.getText(), line: file.lineOf(node.getStart(sourceFile)) });
      return;
    }
    if (ts.isStringLiteralLike(node)) strings.push({ text: node.text, line: file.lineOf(node.getStart(sourceFile)) });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return strings;
}

function cssBlocks(text: string, selector: RegExp) {
  const blocks: Array<{ index: number; body: string }> = [];
  for (let match = selector.exec(text); match; match = selector.exec(text)) {
    const start = text.indexOf("{", match.index);
    if (start === -1) break;
    let depth = 0;
    let end = start;
    for (; end < text.length; end++) {
      if (text[end] === "{") depth++;
      else if (text[end] === "}" && --depth === 0) break;
    }
    blocks.push({ index: match.index, body: text.slice(start + 1, end) });
    selector.lastIndex = end;
  }
  return blocks;
}

export const uiRules: Rule[] = [
  {
    id: "wcag-accessible-names",
    summary: "WCAG 1.1.1/4.1.2: images have alt text, and icon-only buttons and links have an accessible name (aria-label or accessibilityLabel).",
    files: (file) => WEB_UI(file) || NATIVE_UI(file),
    check: (file) =>
      find(file, (node) => {
        if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
          const tag = jsxTagName(node);
          if ((tag === "img" || tag === "Image") && WEB_UI(file.path) && !hasAccessibleName(node, ["alt"])) return `<${tag}> without alt text (use alt="" for decoration)`;
        }
        if (!ts.isJsxElement(node)) return null;
        const opening = node.openingElement;
        const tag = jsxTagName(opening);
        if (WEB_UI(file.path) && /^(button|Button|a|Link|IconButton)$/.test(tag) && onlyIconChildren(node.children)) {
          return hasAccessibleName(opening, ["aria-label", "aria-labelledby", "title"]) ? null : `icon-only <${tag}> without aria-label`;
        }
        if (NATIVE_UI(file.path) && /^(Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback)$/.test(tag) && onlyIconChildren(node.children)) {
          return hasAccessibleName(opening, ["accessibilityLabel", "aria-label"]) ? null : `icon-only <${tag}> without accessibilityLabel`;
        }
        return null;
      }),
    examples: {
      path: "apps/web/components/toolbar.tsx",
      bad: ['const a = <img src="/logo.svg" />;', "const b = <Button size=\"icon\"><TrashIcon /></Button>;", "const c = <button onClick={close}><XIcon className=\"size-4\" /></button>;"],
      good: [
        'const a = <img src="/logo.svg" alt="" />;',
        'const b = <Button size="icon" aria-label="Delete"><TrashIcon /></Button>;',
        "const c = <Button><TrashIcon /> Delete</Button>;",
      ],
    },
  },
  {
    id: "wcag-keyboard-access",
    summary: "WCAG 2.1.1/2.4.3: clickable non-interactive elements need a role and a key handler (prefer a real button), and tabIndex is never positive.",
    files: WEB_UI,
    check: (file) =>
      find(file, (node) => {
        if (!ts.isJsxSelfClosingElement(node) && !ts.isJsxOpeningElement(node)) return null;
        const tabIndex = textOf(jsxAttribute(node, "tabIndex"));
        if (/^\{\s*[1-9]/.test(tabIndex)) return "positive tabIndex breaks the natural focus order";
        const tag = jsxTagName(node);
        if (!NON_INTERACTIVE.has(tag) || !jsxAttribute(node, "onClick") || hasSpreadAttributes(node)) return null;
        const keyboard = ["onKeyDown", "onKeyUp", "onKeyPress"].some((name) => jsxAttribute(node, name));
        return jsxAttribute(node, "role") && keyboard ? null : `<${tag} onClick> is not keyboard accessible; use a <button> or add role + onKeyDown`;
      }),
    examples: {
      path: "apps/web/components/row.tsx",
      bad: ["const a = <div onClick={open}>Open</div>;", "const b = <span tabIndex={2} />;"],
      good: ["const a = <button type=\"button\" onClick={open}>Open</button>;", 'const b = <div role="button" tabIndex={0} onClick={open} onKeyDown={onKey}>Open</div>;'],
    },
  },
  {
    id: "wcag-visible-focus",
    summary: "WCAG 2.4.7: removing the outline (`outline-none`) requires a focus-visible style on the same element.",
    files: WEB_UI,
    check: (file) =>
      classStrings(file)
        .filter(({ text }) => /(^|[\s"'`])outline-none\b/.test(text) && !/\b(focus-visible|focus|group-focus-visible|peer-focus-visible|has-focus-visible):/.test(text))
        .map(({ line }) => ({ line, message: "outline-none without a focus-visible: style; keyboard focus becomes invisible" })),
    examples: {
      path: "apps/web/components/row.tsx",
      bad: ['const a = <button className="rounded outline-none" />;'],
      good: ['const a = <button className="rounded outline-none focus-visible:ring-2 focus-visible:ring-ring" />;'],
    },
  },
  {
    id: "wcag-allow-zoom",
    summary: "WCAG 1.4.4: never disable pinch zoom or cap the viewport scale.",
    files: (file) => ALL_UI_CODE(file) || WEB_STYLES(file),
    check: (file) =>
      matchLines(
        file,
        /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b|userScalable\s*:\s*false|maximumScale\s*:\s*1\b/,
        (match) => `"${match[0]}" blocks zoom`,
      ),
    examples: {
      path: "apps/web/app/layout.tsx",
      bad: ["export const viewport = { width: 'device-width', maximumScale: 1 };", "export const viewport = { userScalable: false };"],
      good: ["export const viewport = { width: 'device-width', initialScale: 1 };"],
    },
  },
  {
    id: "native-app-theme",
    summary: "Native screens ask useTheme().isDark, because the theme picked in Solace may differ from the phone's.",
    files: (file) => NATIVE_CODE(file) && !file.endsWith("/ThemeProvider.tsx"),
    check: (file) => matchLines(file, /\buseColorScheme\b/, () => "useColorScheme is the phone's theme; use useTheme().isDark from native-core"),
    examples: {
      path: "apps/native-mail/src/hooks/use-reader.ts",
      bad: ['const isDark = useColorScheme() === "dark";'],
      good: ["const { isDark } = useTheme();"],
    },
  },
  {
    id: "theme-tokens-only",
    summary: "UI colors come from theme tokens: no hex/rgb/hsl literals, raw Tailwind palette classes, white/black utilities, or gradients outside palette files.",
    files: (file) => (ALL_UI_CODE(file) || WEB_STYLES(file)) && !COLOR_SOURCES.test(file) && !EMAIL_TEMPLATES.test(file),
    check(file) {
      const findings = matchLines(
        file,
        /["'`(\s:,]#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|(?=[0-9a-fA-F]*[a-fA-F])[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b(?![-\w])|\b(?:rgba?|hsla?|oklch|oklab)\(\s*\d/,
        (match) => `raw color ${match[0].trim()}; use a theme token (bg-accent, theme.colors.*)`,
      );
      findings.push(
        ...matchLines(file, RAW_PALETTE, (match) => `raw palette class ${match[0]}; use a semantic token (bg-background, text-muted-foreground, ...)`),
        ...matchLines(file, /\bbg-gradient-to-|\bbg-linear-|\b(?:linear|radial|conic)-gradient\(/, () => "gradient; Solace surfaces are flat"),
        ...matchLines(file, /\bbackdrop-blur(?:-\w+)?\b|backdrop-filter\s*:/, () => "backdrop blur (glassmorphism, and slow on moving surfaces in Firefox/Safari)"),
      );
      return findings;
    },
    examples: {
      path: "apps/web/components/badge.tsx",
      bad: [
        'const a = <span className="bg-orange-500 text-white" />;',
        'const b = { color: "#ef5a3c" };',
        'const b = { color: "#fff3" };',
        "const c = { backgroundColor: 'rgba(0, 0, 0, 0.4)' };",
        'const d = <div className="bg-gradient-to-r backdrop-blur-md" />;',
      ],
      good: ['const a = <span className="bg-accent text-accent-foreground" />;', "const b = { color: theme.colors.primaryBase };", 'const c = <a href="#main" />;', "// Upstream issue #9151 forced this fallback."],
    },
  },
  {
    id: "modal-content-padding",
    summary: "Modal surfaces inset their content: Header/Footer slots pad themselves, so a title, description or raw element placed directly in DialogContent (or a title in SheetContent/DrawerContent) needs px-*/p-* padding or sr-only.",
    files: WEB_UI,
    check: (file) =>
      find(file, (node) => {
        if (!ts.isJsxElement(node) || !MODAL_CONTENT.test(jsxTagName(node.openingElement))) return null;
        const content = jsxTagName(node.openingElement);
        const flush = flushModalChildren(node.children, content === "DialogContent");
        return flush.length > 0 ? `${flush.map((tag) => `<${tag}>`).join(", ")} sits flush against the ${content} edge; put it in a Header/Footer slot or give it px-*/p-* padding` : null;
      }),
    examples: {
      path: "apps/web/components/confirm.tsx",
      bad: [
        "const a = <DialogContent><DialogTitle>Delete?</DialogTitle><DialogFooter><Button>Delete</Button></DialogFooter></DialogContent>;",
        'const b = <DialogContent><DialogHeader className="p-0"><DialogTitle>Delete?</DialogTitle></DialogHeader></DialogContent>;',
        'const c = <DialogContent><div className="flex flex-col gap-2"><Button>Save</Button></div></DialogContent>;',
        "const d = <DrawerContent><DrawerTitle>Pick a time</DrawerTitle></DrawerContent>;",
        'const e = <DialogContent><div style={{ display: "contents" }}><p>Body</p></div></DialogContent>;',
      ],
      good: [
        "const a = <DialogContent><DialogHeader><DialogTitle>Delete?</DialogTitle></DialogHeader><DialogFooter><Button>Delete</Button></DialogFooter></DialogContent>;",
        'const b = <DialogContent className="p-0"><VisuallyHidden><DialogTitle>Search</DialogTitle></VisuallyHidden><Palette /></DialogContent>;',
        'const c = <DialogContent><DialogHeader className="px-6 pt-6 pr-12" /><div className="sm:px-6 py-4">Body</div></DialogContent>;',
        'const d = <DrawerContent><DrawerTitle className="sr-only">Pick a time</DrawerTitle><div className="flex h-full flex-col" /></DrawerContent>;',
      ],
    },
  },
  {
    id: "list-row-spacing",
    summary: "Rows that highlight on hover, focus or selection sit at least 4px apart (gap-1 on the list, as the mail list's ROW_GAP), so a hovered row never touches the selected one.",
    files: WEB_UI,
    check: (file) =>
      find(file, (node) => {
        if (!ts.isCallExpression(node) || calleeName(node) !== "map" || !node.arguments[0]) return null;
        const row = mappedRow(node.arguments[0]);
        if (!row) return null;
        const container = listContainer(node);
        if (!container || LIST_GAP_CLASS.test(textOf(jsxAttribute(container, "className")))) return null;
        return `<${jsxTagName(row)}> rows highlight but their <${jsxTagName(container)}> list has no gap; give it gap-1 (4px) or more so two highlighted rows never touch`;
      }),
    examples: {
      path: "apps/web/components/settings-list.tsx",
      bad: [
        'const a = <div className="flex flex-col gap-px">{items.map((item) => <button key={item.id} className="rounded-lg px-2 hover:bg-muted">{item.label}</button>)}</div>;',
        'const b = <ul>{items.map((item) => <li key={item.id}><Row item={item} isSelected={item.id === selectedId} /></li>)}</ul>;',
        'const c = <div className="px-2">{items.map((item) => { return <NavRow key={item.id} active={item.id === activeId} />; })}</div>;',
      ],
      good: [
        'const a = <div className="flex flex-col gap-1">{items.map((item) => <button key={item.id} className="rounded-lg px-2 hover:bg-muted">{item.label}</button>)}</div>;',
        'const b = <ul className="flex flex-col gap-1">{items.map((item) => <li key={item.id}><Row item={item} isSelected={item.id === selectedId} /></li>)}</ul>;',
        'const c = <div className="divide-y">{items.map((item) => <div key={item.id} className="px-2 py-3">{item.label}</div>)}</div>;',
        "const d = <PaletteSection>{items.map((item) => <NavRow key={item.id} active={item.id === activeId} />)}</PaletteSection>;",
      ],
    },
  },
  {
    id: "motion-compositor-only",
    summary: "Cross-browser motion animates only transform/opacity: no transition-all or layout-property transitions/keyframes, dvh instead of 100vh/h-screen, press scale exactly 0.96 (better-ui).",
    files: (file) => ALL_UI_CODE(file) || WEB_STYLES(file),
    check(file) {
      const findings = matchLines(
        file,
        new RegExp(`\\btransition-all\\b|\\btransition-\\[[^\\]]*\\b(?:${LAYOUT_PROPERTIES})\\b`),
        (match) => `${match[0]} animates layout properties; transition only transform/opacity (transition-transform, transition-opacity)`,
      );
      findings.push(
        ...matchLines(file, new RegExp(`\\btransition(?:-property)?\\s*:[^;\n]*\\b(?:${LAYOUT_PROPERTIES})\\b`), () => "CSS transition on a layout property; animate transform/opacity"),
        ...matchLines(file, /\b(?:min-|max-)?h-screen\b|\b100vh\b/, (match) => `${match[0]} breaks under mobile browser toolbars; use dvh (h-dvh)`),
        ...matchLines(file, /\bactive:(?:[\w-]+:)*scale-(?!\[0\.96\])[\w[\].-]+|\bwhileTap\b/, (match) => `${match[0]} press scale; buttons scale to exactly 0.96 (motion-safe:active:not-disabled:scale-[0.96])`),
      );
      if (file.path.endsWith(".css")) {
        for (const { index, body } of cssBlocks(file.text, /@keyframes\s+[\w-]+/g)) {
          const properties = [...body.matchAll(/([a-z-]+)\s*:/g)].map((match) => match[1] ?? "");
          const layout = properties.filter((property) => !/^(transform|opacity|visibility|translate|scale|rotate|filter|offset|animation-timing-function|--[\w-]+)$/.test(property));
          if (layout.length > 0) findings.push({ line: file.lineOf(index), message: `@keyframes animates ${[...new Set(layout)].join(", ")}; keyframes may only animate transform/opacity` });
        }
      }
      return findings;
    },
    examples: {
      path: "apps/web/components/drawer.tsx",
      bad: ['const a = <div className="transition-all" />;', 'const b = <div className="transition-[height] duration-200" />;', 'const c = <main className="h-screen" />;', 'const d = <button className="active:scale-95" />;'],
      good: ['const a = <div className="transition-transform duration-200" />;', 'const c = <main className="h-dvh" />;', 'const d = <button className="motion-safe:active:not-disabled:scale-[0.96]" />;', 'const a = { color: "[transition-property:color,opacity]",\nlayout: "inset-0" };'],
    },
  },
  {
    id: "motion-shared-helpers",
    summary: "Motion goes through the shared helpers so reduced motion and Firefox/Safari quirks are handled once: WAAPI via @workspace/ui/lib/motion, no GSAP (its license is not AGPL-compatible), no LayoutAnimation, native driver for core Animated.",
    files: ALL_UI_CODE,
    check: (file) =>
      find(file, (node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const source = node.moduleSpecifier.text;
          if (/^(gsap|@gsap\/react)(\/|$)/.test(source)) return `${source} is not AGPL-compatible; use @workspace/ui/lib/motion (WAAPI)`;
          if (/^(framer-motion|motion\/react|motion)$/.test(source)) return `${source} is not a Solace motion library; use @workspace/ui/lib/motion (WAAPI)`;
        }
        if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return null;
        const method = node.expression.name.text;
        const owner = node.expression.expression.getText();
        const [keyframes] = node.arguments;
        if (method === "animate" && file.path !== "packages/ui/src/lib/motion.ts" && keyframes && (ts.isArrayLiteralExpression(keyframes) || ts.isIdentifier(keyframes)) && /^(element|el|node|content|item|ref\.current|\w+Ref\.current|\w+Element)$/.test(owner)) {
          return "direct Element.animate; use slideFadeIn/slideFadeOut from @workspace/ui/lib/motion";
        }
        if (owner === "LayoutAnimation") return "LayoutAnimation reflows on the JS thread; use Reanimated transform/opacity";
        if (owner === "Animated" && /^(timing|spring|decay)$/.test(method)) {
          const config = node.arguments[1];
          const nativeDriver = config && ts.isObjectLiteralExpression(config) && config.properties.some((p) => p.getText().replace(/\s/g, "") === "useNativeDriver:true");
          return nativeDriver ? null : `Animated.${method} without useNativeDriver: true runs on the JS thread`;
        }
        return null;
      }),
    examples: {
      path: "apps/web/components/drawer.tsx",
      bad: ['import { gsap } from "gsap";', 'import { motion } from "motion/react";', "element.animate([{ opacity: 0 }, { opacity: 1 }], 200);", "LayoutAnimation.easeInEaseOut();", "Animated.timing(value, { toValue: 1 }).start();"],
      good: ["loopMotion(element, PULSE, { duration: 1200 });", "slideFadeIn(element, { y: 8 }, { duration: 200 });", "Animated.timing(value, { toValue: 1, useNativeDriver: true }).start();"],
    },
  },
  {
    id: "toast-helper",
    summary: "Web toasts come from @workspace/ui/lib/toast, which gives errors and toasts with an action 8 seconds.",
    files: (file) => appSourceUnder(["apps/web/", "packages/ui/src/"])(file) && file !== "packages/ui/src/lib/toast.ts",
    check: (file) =>
      find(file, (node) => {
        if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== "sonner") return null;
        const bindings = node.importClause?.namedBindings;
        const importsToast = bindings && ts.isNamedImports(bindings) && bindings.elements.some((element) => (element.propertyName ?? element.name).text === "toast");
        return importsToast ? 'toast from "sonner" closes errors and Undo after 4 seconds; import it from @workspace/ui/lib/toast' : null;
      }),
    examples: {
      path: "apps/web/components/panel.tsx",
      bad: ['import { toast } from "sonner";', 'import { Toaster, toast as notify } from "sonner";'],
      good: ['import { toast } from "@workspace/ui/lib/toast";', 'import { Toaster } from "sonner";'],
    },
  },
  {
    id: "motion-after-paint",
    summary: "Entrances start once their content has painted: two-frame waits use afterPaint (@workspace/calendar-core), native mount fades use useFadeInAfterPaint instead of Reanimated `entering` presets.",
    files: ALL_UI_CODE,
    check: (file) =>
      find(file, (node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const source = node.moduleSpecifier.text;
          const bindings = node.importClause?.namedBindings;
          const preset = source === "react-native-reanimated" && bindings && ts.isNamedImports(bindings)
            ? bindings.elements.find((element) => REANIMATED_ENTERING_PRESET.test(element.name.text))
            : undefined;
          if (preset) return `${preset.name.text} plays in the render frame; use useFadeInAfterPaint from native-core`;
        }
        if (ts.isJsxAttribute(node) && node.name.getText() === "entering") {
          return "`entering` animations start in the render frame; use useFadeInAfterPaint from native-core";
        }
        if (ts.isCallExpression(node) && isFrameRequest(node) && node.arguments[0] && containsFrameRequest(node.arguments[0])) {
          return "hand-rolled two-frame wait; use afterPaint from @workspace/calendar-core";
        }
        return null;
      }),
    examples: {
      path: "apps/web/components/panel.tsx",
      bad: [
        "requestAnimationFrame(() => requestAnimationFrame(() => setOpen(true)));",
        "const view = <Animated.View entering={fade} />;",
        'import { FadeIn } from "react-native-reanimated";',
      ],
      good: [
        "afterPaint(() => setOpen(true));",
        "requestAnimationFrame(() => input.focus());",
        'import { useAnimatedStyle } from "react-native-reanimated";',
        "const fadeIn = useFadeInAfterPaint(200);",
      ],
    },
  },
  {
    id: "motion-reduced-motion",
    summary: "Stylesheets that declare animations honor prefers-reduced-motion.",
    files: sourceUnder(["apps/", "packages/"], /\.css$/),
    check: (file) =>
      /@keyframes|\banimation\s*:/.test(file.text) && !/prefers-reduced-motion/.test(file.text)
        ? [{ line: 1, message: "animations without a prefers-reduced-motion override" }]
        : [],
    examples: {
      path: "apps/web/app/extra.css",
      bad: ["@keyframes fade { from { opacity: 0 } to { opacity: 1 } }\n.a { animation: fade 1s; }"],
      good: ["@keyframes fade { from { opacity: 0 } to { opacity: 1 } }\n@media (prefers-reduced-motion: reduce) { .a { animation: none; } }"],
    },
  },
];
