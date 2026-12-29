import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import ts from "typescript";

// Layer rule (plan §4.6, DATA-05): the pure layers never import Obsidian or
// the layers above them. app/ and persistence/ talk to Obsidian through ports.
const pureLayerImports = {
	paths: [{ name: "obsidian", message: "Pure layers must not import obsidian (plan §4.6, DATA-05)." }],
	patterns: [
		{ group: ["obsidian/*"], message: "Pure layers must not import obsidian (plan §4.6, DATA-05)." },
		{ group: ["**/obsidian/**", "**/ui/**"], message: "Pure layers must not depend on the Obsidian or UI layers." },
	],
};

// Fences: an idea that has one owner in src/ is written nowhere else. Each fence names the owner in its message.
// `allowed` lists the owner, and code that predates the fence: a file maps to true (anywhere in it) or to the names
// of the functions, methods and constants that may hold the pattern. Remove an entry when its code calls the owner,
// and never add one for new code.
const TIME = "src/domain/time.ts";
const calls = (name) => `CallExpression[callee.property.name='${name}']`;
const mathCall = (name) => `CallExpression[callee.object.name='Math'][callee.property.name='${name}']`;
/** A call of Math's `outer` around `inner`, where only one of its two arguments is that call: not the larger of two pairs. */
const rangeOf = (outer, inner) => `${mathCall(outer)}[arguments.length=2]:not([arguments.0.callee.property.name='${inner}'][arguments.1.callee.property.name='${inner}']) > ${mathCall(inner)}.arguments`;
const PLANNED = "[name='plannedDurationMin']";
const HALF_HOUR = "Literal[value=30]";
const FALLBACK = ":matches(ConditionalExpression, LogicalExpression)";
const CLAMP_MESSAGE = "Keeping a number in a range is clamp (src/domain/text.ts).";
const files = (...names) => Object.fromEntries(names.map((name) => [name, true]));
const FENCES = [
	{
		message: "Date and time code goes through src/domain/time.ts.",
		selectors: ["ImportDeclaration[source.value=/^luxon/]", "ImportExpression[source.value=/^luxon/]"],
		allowed: files(TIME, "src/domain/calendar.ts", "src/app/DataService.ts", "src/parsing/dates.ts", "src/ui/focus/format.ts", "src/ui/hooks.ts"),
	},
	{
		message: "Date and time code goes through src/domain/time.ts.",
		selectors: ["NewExpression[callee.name='Date']"],
		allowed: files(TIME, "src/domain/ports.ts"),
	},
	{
		message: "Never use chrono-node's result.date(); read the parsed components.",
		selectors: ["CallExpression[callee.property.name='date'][arguments.length=0]"],
	},
	{
		message: "Building a date from its parts is owned by src/domain/time.ts: use utcDay, dayNumOf (times DAY_MS for milliseconds), dateOf or monthStart.",
		selectors: [
			"CallExpression[callee.property.name=/^setUTC/]",
			"CallExpression[callee.object.name='Date'][callee.property.name='UTC']",
			"CallExpression[callee.object.name='Date'][callee.property.name='parse'] > :matches(TemplateLiteral, BinaryExpression).arguments",
			"NewExpression[callee.name='Date'] > TemplateLiteral.arguments",
			"CallExpression[callee.object.name='DateTime'][callee.property.name=/^(utc|local|fromObject)$/]",
		],
		allowed: { [TIME]: ["computeSteadyDay"], "src/parsing/dates.ts": ["wallOf", "componentsIn"] },
	},
	{
		message: "An instant as text is owned by src/domain/time.ts: use instantOf, instantFromNow or utcDateOf, or nowInstant (src/domain/ports.ts).",
		selectors: [calls("toISOString")],
		allowed: { [TIME]: ["instantOf", "instantFromNow", "utcDateOf"], "src/domain/ports.ts": ["nowInstant"], "src/persistence/backups.ts": ["fileStamp"] },
	},
	{
		message: "The date and the clock time of a wall time are wallDateOf, wallClockOf and wallMinutesOf (src/domain/time.ts).",
		// The first ten characters of any other text are no date, so the text has to be called `local`.
		selectors: [
			"CallExpression[callee.property.name=/^(slice|substring)$/][arguments.0.value=0][arguments.1.value=10]:matches([callee.object.name=/^local$|Local$/], [callee.object.property.name='local'])",
			"CallExpression[callee.property.name=/^(slice|substring)$/][arguments.0.value=11][arguments.1.value=16]",
		],
		allowed: { [TIME]: ["wallDateOf", "wallClockOf"] },
	},
	{
		message: "Clock times and wall times are written by clockTimeOf and wallTimeOf (src/domain/time.ts).",
		selectors: [":matches(CallExpression[callee.name=/format/i], CallExpression[callee.property.name=/format/i]) > Literal.arguments[value='HH:mm']", "Literal[value=/^yyyy-MM-dd'T'HH:mm$/]"],
		allowed: { [TIME]: ["clockTimeOf", "LOCAL_FORMAT"] },
	},
	{
		message: "The length of a day is DAY_MIN or DAY_MS (src/domain/time.ts).",
		selectors: ["BinaryExpression[operator=/^[*\\/%]$/] > Literal[value=1440]", "Literal[value=86400000]", "BinaryExpression[operator='*'][left.value=24][right.value=60]", "BinaryExpression[operator='*'][left.value=60][right.value=24]"],
		allowed: { [TIME]: ["DAY_MS", "fmtMin"], "src/ui/format.ts": ["formatAgo"] },
	},
	{
		message: "How long a task with no planned duration lasts is decided in src/domain/calendar.ts (layoutWeek): share that rule, do not write it again.",
		selectors: [
			`:matches(ConditionalExpression, LogicalExpression, ReturnStatement) > Identifier[name='DEFAULT_DURATION_MIN']`,
			`BinaryExpression[operator=/^[<>]=?$/]:matches([left.raw=/^[01]$/], [right.raw=/^[01]$/]) > :matches(MemberExpression[property.name='plannedDurationMin'], Identifier${PLANNED})`,
			`${FALLBACK}:has(${PLANNED}) > ${HALF_HOUR}`,
			`IfStatement:has(.test${PLANNED}, .test ${PLANNED}) ReturnStatement > ${HALF_HOUR}`,
			`IfStatement:has(.test${PLANNED}, .test ${PLANNED}) ~ ReturnStatement > ${HALF_HOUR}`,
			// The field under another name: unpacked, or held by a constant.
			`:function:has(:matches(ObjectPattern > Property[shorthand=false][key.name='plannedDurationMin'], VariableDeclarator[init.property.name='plannedDurationMin'])) :matches(${FALLBACK}, ReturnStatement) > ${HALF_HOUR}`,
		],
		allowed: { "src/domain/calendar.ts": ["layoutWeek"], "src/ui/calendar/dnd.ts": ["resolveDrop"], "src/ui/focus/Controls.tsx": ["FocusTaskCard"] },
	},
	{
		message: "Line endings are unixLineEnds (src/domain/text.ts).",
		selectors: ["CallExpression[callee.property.name=/^replace(All)?$/][arguments.1.value='\\n'] > Literal.arguments[regex.pattern=/^(\\\\r\\\\n\\??|\\\\r\\?\\\\n|\\\\r\\\\n\\|\\\\r(\\|\\\\n)?)$/]", "CallExpression[callee.property.name='replaceAll'][arguments.0.value='\\r\\n'][arguments.1.value='\\n']"],
		allowed: { "src/domain/text.ts": ["unixLineEnds"] },
	},
	{
		message: "Collapsed whitespace is collapseWhitespace (src/domain/text.ts).",
		selectors: ["CallExpression[callee.property.name=/^replace(All)?$/][arguments.1.value=' '] > Literal.arguments[regex.pattern='\\\\s+']"],
		allowed: { "src/domain/text.ts": ["collapseWhitespace"], "src/parsing/duration.ts": ["matchDurationAt"] },
	},
	{
		message: "Typed text as names keep it is normalizedText (src/domain/text.ts).",
		selectors: ["CallExpression[callee.property.name='trim'] > MemberExpression > CallExpression[callee.property.name='normalize']", "CallExpression[callee.property.name='normalize'] > MemberExpression > CallExpression[callee.property.name='trim']"],
		allowed: { "src/domain/text.ts": ["normalizedText"] },
	},
	{
		message: CLAMP_MESSAGE,
		selectors: [rangeOf("max", "min"), rangeOf("min", "max")],
		allowed: { "src/domain/text.ts": ["clamp"], "src/domain/calendar.ts": ["resizedDuration"], "src/obsidian/aiAppsServer.ts": ["constructor"] },
	},
	{
		message: "A plural is plural(n, word, many) (src/domain/text.ts).",
		selectors: ["ConditionalExpression[test.right.value=1][consequent.value=''][alternate.value='s']", "ConditionalExpression[test.right.value=1][consequent.value='s'][alternate.value='']"],
	},
	{
		message: "The name of the Inbox is INBOX_NAME (src/domain/types.ts).",
		selectors: ["Literal[value='Inbox']", "JSXText[value=/^\\s*Inbox\\s*$/]"],
		// The remote service's own name for its project, which does not follow ours.
		allowed: { "src/domain/types.ts": ["INBOX_NAME"], "src/app/tickTickLink.ts": ["INBOX_LABEL"] },
	},
	{
		message: "The name of a file in a path is fileNameOf or noteDisplayName (src/domain/notes.ts).",
		// A zone and a link have parts between slashes too, so the text has to be called a path.
		selectors: [
			"CallExpression[callee.property.name='lastIndexOf'][arguments.0.value='/'][arguments.length=1]:matches([callee.object.name=/path$/i], [callee.object.property.name=/path$/i])",
			"CallExpression[callee.property.name='pop'] > MemberExpression > CallExpression[callee.property.name='split'][arguments.0.value='/']:matches([callee.object.name=/path$/i], [callee.object.property.name=/path$/i])",
		],
		allowed: { "src/domain/notes.ts": ["fileNameOf"] },
	},
	{
		message: "Dates and times are shown by formatDate, formatDateSpec and formatInstant (src/ui/format.ts).",
		selectors: ["CallExpression[callee.property.name=/^toLocale(Date|Time)String$/]"],
	},
];

/** `v < low ? low : v > high ? high : v`, in any order: a selector cannot see that two names are the same. */
const clampRule = {
	create(context) {
		const text = (n) => context.sourceCode.getText(n);
		// `clamp` takes numbers. A range of dates or months, which are text, has no owner.
		const { program, getTypeAtLocation } = context.sourceCode.parserServices;
		const isText = (n) => Boolean(program && getTypeAtLocation(n).flags & ts.TypeFlags.StringLike);
		/** What `choice` does with `value`: keeps it above or below a bound, and what it gives for the rest. */
		const cut = (choice, value) => {
			if (choice.type !== "ConditionalExpression" || !/^[<>]=?$/u.test(choice.test.operator)) return null;
			const sides = [text(choice.test.left), text(choice.test.right)];
			const at = sides.indexOf(value);
			const bound = [choice.consequent, choice.alternate].findIndex((n) => text(n) === sides[1 - at]);
			if (bound === -1) return null;
			const below = choice.test.operator.startsWith("<") === (at === 0);
			return { above: below === (bound === 0), rest: bound === 0 ? choice.alternate : choice.consequent };
		};
		return {
			ConditionalExpression(node) {
				const isClamp = [node.test.left, node.test.right].some((side) => {
					const value = side && text(side);
					const outer = side && cut(node, value);
					const inner = outer && cut(outer.rest, value);
					return inner && inner.above !== outer.above && text(inner.rest) === value;
				});
				if (isClamp && !isText(node)) context.report({ node, message: CLAMP_MESSAGE });
			},
		};
	},
};

/** The rule for one file: every fence, except where the file or the named code in it is allowed. */
function fenceRule(file) {
	const bans = FENCES.flatMap(({ message, selectors, allowed = {} }) => {
		const names = allowed[file];
		if (names === true) return [];
		const outside = (names ?? []).map((name) => `:not([id.name='${name}'] *):not([key.name='${name}'] *)`).join("");
		return selectors.map((selector) => ({ selector: selector + outside, message }));
	});
	return { "no-restricted-syntax": ["error", ...bans] };
}
// A later block replaces the rule of an earlier one, so a file with an exception gets the whole list again.
const fenceBlocks = [
	{ files: ["src/**/*.ts", "src/**/*.tsx"], plugins: { logwell: { rules: { clamp: clampRule } } }, rules: { ...fenceRule(null), "logwell/clamp": "error" } },
	...[...new Set(FENCES.flatMap(({ allowed = {} }) => Object.keys(allowed)))].map((file) => ({ files: [file], rules: fenceRule(file) })),
];

export default defineConfig([
	globalIgnores(["main.js", "node_modules/**", "coverage/**", "test-vault/**", "dev-vault/**", ".claude/**", ".obsidian-cache/**", "e2e-tests/**", "wdio.conf.mts", "wdio.screenshots.mts", "scripts/**"]),
	...obsidianmd.configs.recommended,
	{
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: ["eslint.config.mjs", "esbuild.config.mjs", "bridge/server/index.mjs"],
				},
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	{
		rules: {
			"obsidianmd/ui/sentence-case": ["warn", { enforceCamelCaseLower: true, brands: ["Logwell", "Checkpoint", "Obsidian Sync", "Git", "TickTick"] }],
		},
	},
	{
		files: ["src/domain/**/*.ts", "src/parsing/**/*.ts", "src/persistence/**/*.ts", "src/app/**/*.ts"],
		rules: {
			"no-restricted-imports": ["error", pureLayerImports],
		},
	},
	{
		// src/ui talks to Obsidian only through UiHost, so it never imports obsidian itself.
		files: ["src/ui/**/*.ts", "src/ui/**/*.tsx"],
		rules: {
			"no-restricted-imports": [
				"error",
				{
					paths: [{ name: "obsidian", message: "src/ui must not import obsidian; use UiHost." }],
					patterns: [{ group: ["obsidian/*"], message: "src/ui must not import obsidian; use UiHost." }],
				},
			],
		},
	},
	{
		files: ["src/domain/**/*.ts", "src/parsing/**/*.ts"],
		rules: {
			"no-restricted-imports": [
				"error",
				{
					...pureLayerImports,
					patterns: [
						...pureLayerImports.patterns,
						{
							group: ["**/persistence/**", "**/app/**"],
							message: "domain/ and parsing/ sit below persistence/ and app/.",
						},
					],
				},
			],
		},
	},
	...fenceBlocks,
	{
		files: ["esbuild.config.mjs"],
		rules: {
			"obsidianmd/no-nodejs-modules": "off",
			"import/no-extraneous-dependencies": "off",
		},
	},
	{
		// Standalone Node stdio bridge for Claude Desktop (never runs inside Obsidian, where `requestUrl` and `window` timers exist).
		files: ["bridge/server/index.mjs"],
		languageOptions: {
			globals: { process: "readonly" },
		},
		rules: {
			"no-restricted-globals": "off",
			"obsidianmd/prefer-window-timers": "off",
		},
	},
	{
		files: ["tests/**/*.ts", "tests/**/*.tsx", "vitest.config.ts"],
		rules: {
			"import/no-extraneous-dependencies": "off",
			// Tests run in Node or happy-dom, where Obsidian's DOM helpers do not exist.
			"obsidianmd/prefer-create-el": "off",
			"obsidianmd/prefer-window-timers": "off",
			// They never run on a phone, so Node's modules and globals are fine; the type check finds undefined names.
			"obsidianmd/no-nodejs-modules": "off",
			"no-undef": "off",
		},
	},
]);
