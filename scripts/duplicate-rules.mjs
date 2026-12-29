// The comparison behind scripts/check-duplicates.mjs: finds code in src/ that says the same thing twice, also when
// the names, the types or the way it is written differ. Uses the installed `typescript` package only.
//
// Every expression and function is rewritten to one normal form: local names become numbers, types and brackets go
// away, `a > b` and `b < a` are one comparison, `if (c) return x; return y` is `c ? x : y`, a test and its negation are
// one test, and a constant that only names a short expression is replaced by it. What keeps its name is what carries
// the meaning: fields, imported and top-level names, literals. Two pieces with one normal form are copies.
//
// A match counts only when it says enough. The measure is the rarity of its names: a field that half of src/ uses adds
// nearly nothing, one that three functions use adds a lot.

import ts from "typescript";

const K = ts.SyntaxKind;

/** The limits of each rule. Raised or lowered only together with the examples in tests/scripts. */
export const LIMITS = {
	/** A named function or constant whose whole body stands somewhere else too. */
	owned: { size: 8, rarity: 12 },
	/** A constant table of words or names. One of plain numbers says nothing: two ranges may both be 1 to 60. */
	table: { size: 5, words: 2, rarity: 18 },
	/** The same code twice in the middle of functions, where neither copy has a name. */
	unnamed: { size: 25, rarity: 30 },
	/** Two named functions that differ in a line. */
	similar: { size: 30, score: 0.8 },
	/** Two functions built on the same rarely used calls of the platform or a library. */
	platform: { calls: 2, users: 3, share: 0.6, size: 60 },
	/** A sentence that a constant already holds. */
	sentence: 20,
	regex: 8,
};

/**
 * The rarity of a name falls when unrelated code starts to use it, so a match at its limit can drop out by itself. A
 * match down to this share of the limit is still found, as not `firm`: never an error, but its baseline entry holds.
 */
const SLACK = 0.75;

/** The most statements in a row that are compared as one piece. */
const WINDOW = 6;
/** Library types whose methods are plain language: sharing them says nothing about the idea. */
const EVERYDAY = new Set(["Array", "ReadonlyArray", "ArrayConstructor", "Map", "ReadonlyMap", "Set", "ReadonlySet", "String", "StringConstructor", "Number", "NumberConstructor", "Object", "ObjectConstructor", "Math", "JSON", "Promise", "PromiseConstructor"]);
/** Type helpers that take a type out of another one: written twice, the result deserves a name. */
const DERIVED_TYPES = new Set(["Extract", "Exclude", "ReturnType", "Parameters", "Awaited"]);

const bodyOf = (n) => (ts.isFunctionLike(n) && n.body ? n.body : null);

/** Brackets, casts and `!`, which do not change a value. */
const isWrapper = (e) => ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e);
function bare(e) {
	while (isWrapper(e)) e = e.expression;
	return e;
}

const hasModifier = (n, kind) => ts.canHaveModifiers(n) && (ts.getModifiers(n)?.some((m) => m.kind === kind) ?? false);
const isTopLevel = (n) => {
	for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p) || ts.isClassLike(p)) return false;
	return true;
};
const group = (map, key, value) => {
	const list = map.get(key);
	if (list === undefined) map.set(key, [value]);
	else list.push(value);
};

/** The named declarations of a top-level statement. */
function declarationsOf(n) {
	const list = ts.isVariableStatement(n) ? [...n.declarationList.declarations] : [n];
	const kinds = [ts.isVariableDeclaration, ts.isFunctionDeclaration, ts.isClassDeclaration, ts.isInterfaceDeclaration, ts.isTypeAliasDeclaration, ts.isEnumDeclaration];
	return list.filter((d) => kinds.some((is) => is(d)) && d.name && ts.isIdentifier(d.name));
}
const fieldsOf = (d) => (ts.isInterfaceDeclaration(d) ? d.members.filter((m) => ts.isPropertySignature(m) && ts.isIdentifier(m.name)) : []);

/** What `sources` declare, as "file name": every top-level name, and every interface field as "Name.field". */
export function declaredNames(sources) {
	const names = new Set();
	for (const [path, text] of sources) {
		for (const statement of ts.createSourceFile(path, text, ts.ScriptTarget.ES2022).statements) {
			for (const d of declarationsOf(statement)) {
				names.add(`${path} ${d.name.text}`);
				for (const m of fieldsOf(d)) names.add(`${path} ${d.name.text}.${m.name.text}`);
			}
		}
	}
	return names;
}

/** Parsed library files, kept between runs. */
const libraryFiles = new Map();

/** A program over `sources` (path from the root -> text); libraries come from the root's node_modules. */
function programOf(sources, root) {
	const options = {
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
		types: [],
		jsx: ts.JsxEmit.ReactJSX,
		jsxImportSource: "preact",
		strict: true,
		skipLibCheck: true,
		noEmit: true,
	};
	const host = ts.createCompilerHost(options);
	const own = new Map([...sources].map(([path, text]) => [`${root}/${path}`, text]));
	const { fileExists, readFile, getSourceFile } = host;
	host.getCurrentDirectory = () => root;
	host.fileExists = (f) => own.has(f) || (!f.startsWith(`${root}/src/`) && fileExists(f));
	host.readFile = (f) => own.get(f) ?? readFile(f);
	host.getSourceFile = (f, version) => {
		if (own.has(f)) return ts.createSourceFile(f, own.get(f), version, true);
		if (!libraryFiles.has(f)) libraryFiles.set(f, getSourceFile(f, version));
		return libraryFiles.get(f);
	};
	return ts.createProgram([...own.keys()], options, host);
}

// ---- The normal form -------------------------------------------------------------------------------------------

const NEGATED = { "===": "!==", "!==": "===", "<": ">=", ">=": "<", ">": "<=", "<=": ">" };

/**
 * `op` with its parts: the text of the normal form, its size, and the names and literals that carry its meaning.
 * `written` is the size as the source has it, where a constant that was replaced by its expression is one name.
 */
function make(op, parts = [], facts = []) {
	const all = new Set(facts);
	let size = 1;
	let written = 1;
	for (const p of parts) {
		size += p.size;
		written += p.written;
		for (const f of p.facts) all.add(f);
	}
	return { op, parts, size, written, facts: all, text: parts.length === 0 ? op : `${op}(${parts.map((p) => p.text).join(",")})` };
}

function normalizer(checker) {
	const ids = new Map();
	/** The field an object was read from, by the id it got: `.chip` for the `d.chip` of `d.chip.rule`. */
	const fieldOf = new Map();
	const cache = new Map();

	function symbolOf(id) {
		let s = ts.isShorthandPropertyAssignment(id.parent) ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
		if (s !== undefined && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
		return s;
	}
	function isLocal(symbol) {
		const d = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
		for (let p = d?.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return true;
		return false;
	}
	/** The short expression a local constant of a plain value stands for, or null. */
	function meaning(id) {
		const s = symbolOf(id);
		const d = s?.valueDeclaration;
		if (!d || !ts.isVariableDeclaration(d) || !d.initializer || !ts.isIdentifier(d.name) || !(d.parent.flags & ts.NodeFlags.Const) || !isValue(s)) return null;
		// A call stays where it is: what it gives may change from one call to the next.
		const plain = (n) => !ts.isCallExpression(n) && ts.forEachChild(n, (c) => (plain(c) ? undefined : true)) === undefined;
		const e = bare(d.initializer);
		return plain(e) ? e : null;
	}
	const VALUE = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined;
	/** Whether a name holds text, a number or a flag. An object is a name to read fields from, wherever it came from. */
	function isValue(symbol) {
		const type = checker.getTypeOfSymbol(symbol);
		return (type.isUnion() ? type.types : [type]).every((t) => t.flags & VALUE);
	}

	const nothing = () => make("null");
	/** Text in the source. An empty one and a space say nothing. */
	const text = (words) => make(JSON.stringify(words), [], words.trim() !== "" ? [`"${words}`] : []);
	const isNothing = (e) => {
		const b = bare(e);
		return b.kind === K.NullKeyword || (ts.isIdentifier(b) && b.text === "undefined");
	};
	function compare(op, a, b) {
		if (op === ">") return make("<", [b, a]);
		if (op === ">=") return make("<=", [b, a]);
		return (op === "===" || op === "!==") && a.text < b.text ? make(op, [b, a]) : make(op, [a, b]);
	}
	function not(expression) {
		const e = bare(expression);
		if (ts.isPrefixUnaryExpression(e) && e.operator === K.ExclamationToken) return norm(e.operand);
		if (ts.isBinaryExpression(e)) {
			const op = ts.tokenToString(e.operatorToken.kind);
			if (op === "&&") return make("||", [not(e.left), not(e.right)]);
			if (op === "||") return make("&&", [not(e.left), not(e.right)]);
			if (op in NEGATED) return compare(NEGATED[op], norm(e.left), norm(e.right));
		}
		const named = ts.isIdentifier(e) ? meaning(e) : null;
		return named !== null ? not(named) : make("!", [norm(e)]);
	}
	/** `test ? yes : no`, written with whichever of the test and its negation sorts first. */
	function choice(test, yes, no) {
		const plain = norm(test);
		const negated = not(test);
		return negated.text < plain.text ? make("?", [negated, no, yes]) : make("?", [plain, yes, no]);
	}
	/** `(test ? x : null) ?? y` is `test ? x : y`. */
	function fallback(left, right) {
		let l = bare(left);
		if (ts.isIdentifier(l)) l = bare(meaning(l) ?? l);
		if (ts.isConditionalExpression(l)) {
			if (isNothing(l.whenFalse)) return choice(l.condition, norm(l.whenTrue), norm(right));
			if (isNothing(l.whenTrue)) return choice(l.condition, norm(right), norm(l.whenFalse));
		}
		return make("??", [norm(left), norm(right)]);
	}

	function norm(expression) {
		const e = bare(expression);
		let known = cache.get(e);
		if (known === undefined) {
			known = expressionOf(e);
			cache.set(e, known);
		}
		return known;
	}
	function expressionOf(e) {
		if (ts.isIdentifier(e)) return identifier(e);
		if (e.kind === K.ThisKeyword) return make("<this>");
		if (e.kind === K.NullKeyword) return nothing();
		if (ts.isPropertyAccessExpression(e)) return make(`.${e.name.text}`, [holder(norm(e.expression))], [`.${e.name.text}`]);
		if (ts.isStringLiteralLike(e)) return text(e.text);
		if (ts.isNumericLiteral(e)) return make(e.text, [], Number(e.text) > 2 ? [`#${e.text}`] : []);
		if (ts.isRegularExpressionLiteral(e)) return make(e.text, [], [e.text]);
		if (ts.isConditionalExpression(e)) return choice(e.condition, norm(e.whenTrue), norm(e.whenFalse));
		if (ts.isPrefixUnaryExpression(e) && e.operator === K.ExclamationToken) return not(e.operand);
		if (ts.isPrefixUnaryExpression(e) || ts.isPostfixUnaryExpression(e)) return make(`${K[e.kind]}${ts.tokenToString(e.operator)}`, [norm(e.operand)]);
		if (ts.isBinaryExpression(e)) {
			const op = ts.tokenToString(e.operatorToken.kind);
			if (op in NEGATED) return compare(op, norm(e.left), norm(e.right));
			return op === "??" ? fallback(e.left, e.right) : make(op, [norm(e.left), norm(e.right)]);
		}
		if (ts.isObjectLiteralExpression(e)) return make("{}", e.properties.map(propertyOf));
		return other(e);
	}
	/**
	 * What a field is read from. `d.chip` and a parameter that holds a chip are one thing, with a field name here and
	 * none there, so the name is kept aside: two pieces are the same unless they name different fields (`numbered`).
	 */
	function holder(from) {
		let f = from;
		while (f.op.startsWith(".") && f.parts.length === 1) f = f.parts[0];
		if (f === from || !f.op.startsWith("<")) return from;
		const held = local(from.text);
		fieldOf.set(held.op, from.op);
		return held;
	}
	function identifier(e) {
		if (e.text === "undefined") return nothing();
		const s = symbolOf(e);
		if (!isLocal(s)) {
			const name = s === undefined ? e.text : s.name;
			return make(name, [], [`@${name}`]);
		}
		const named = meaning(e);
		if (named !== null) return { ...norm(named), written: 1 };
		return unpacked(s) ?? local(s);
	}
	const local = (key) => {
		if (!ids.has(key)) ids.set(key, ids.size);
		return make(`<${ids.get(key)}>`);
	};
	/**
	 * `minutes` of `({ minutes }) => …` and `const { minutes } = task` is the field it was read from; null for any other
	 * name.
	 */
	function unpacked(symbol) {
		const d = symbol.valueDeclaration;
		if (!d || !ts.isBindingElement(d) || !ts.isObjectBindingPattern(d.parent)) return null;
		const key = d.propertyName ?? d.name;
		if (!ts.isIdentifier(key) || !isValue(symbol)) return null;
		return make(`.${key.text}`, [local(d.parent)], [`.${key.text}`]);
	}
	function propertyOf(p) {
		if (ts.isSpreadAssignment(p)) return make("...", [norm(p.expression)]);
		const name = p.name.getText();
		const value = ts.isShorthandPropertyAssignment(p) ? norm(p.name) : ts.isPropertyAssignment(p) ? norm(p.initializer) : functionOf(p);
		return make(`${name}:`, [value], [`.${name}`]);
	}
	function other(n) {
		if (bodyOf(n) !== null) return functionOf(n);
		if (ts.isJsxAttribute(n)) return make(`${n.name.getText()}=`, n.initializer ? [any(n.initializer)] : [], [`.${n.name.getText()}`]);
		if (ts.isJsxText(n)) return text(n.text.trim());
		if (ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) return text(n.text);
		const parts = [];
		ts.forEachChild(n, (c) => {
			if (!ts.isTypeNode(c)) parts.push(any(c));
		});
		return make(K[n.kind], parts);
	}
	function any(n) {
		if (ts.isStatement(n)) return statement(n);
		return ts.isExpression(n) ? norm(n) : other(n);
	}
	function functionOf(f) {
		const body = make("block", ts.isBlock(f.body) ? statements(f.body.statements) : [giving(norm(f.body))]);
		return make(`fn${f.parameters.length}`, [...f.parameters.map(other), body]);
	}
	const giving = (value) => make(K[K.ReturnStatement], [value]);
	/** What a statement returns when that is all it does. */
	function returned(s) {
		if (ts.isReturnStatement(s)) return s.expression ?? null;
		return ts.isBlock(s) && s.statements.length === 1 ? returned(s.statements[0]) : null;
	}
	function statements(list) {
		const out = [];
		for (let i = 0; i < list.length; i++) {
			const s = list[i];
			if (ts.isIfStatement(s) && !s.elseStatement && i === list.length - 2) {
				const yes = returned(s.thenStatement);
				const no = returned(list[i + 1]);
				if (yes !== null && no !== null) {
					out.push(giving(choice(s.expression, norm(yes), norm(no))));
					break;
				}
			}
			if (ts.isVariableStatement(s) && s.declarationList.declarations.every((d) => ts.isIdentifier(d.name) && meaning(d.name) !== null)) continue;
			out.push(statement(s));
		}
		return out;
	}
	function statement(s) {
		if (ts.isExpressionStatement(s)) return norm(s.expression);
		if (!ts.isBlock(s)) return other(s);
		return s.statements.length === 1 ? statement(s.statements[0]) : make("block", statements(s.statements));
	}
	/** A normal form as text with its local names numbered in the order they appear, and the field each was read from. */
	function numbered(f) {
		const seen = [];
		const text = f.text.replace(/<(?:\d+|this)>/gu, (id) => {
			if (!seen.includes(id)) seen.push(id);
			return `$${seen.indexOf(id) + 1}`;
		});
		return { text, held: seen.map((id) => fieldOf.get(id)) };
	}
	return { norm, functionOf, statements, symbolOf, numbered };
}

// ---- What src/ holds -------------------------------------------------------------------------------------------

/** The name of a function, also of `const name = () => …`, or null. */
function nameOf(f) {
	const holder = f.parent.initializer === f ? f.parent : f;
	return holder.name && ts.isIdentifier(holder.name) ? holder.name.text : null;
}

/** The top-level name a node belongs to, with the member for a class: what a finding and the baseline call it. */
function placeOf(node) {
	const names = [];
	for (let n = node; n; n = n.parent) {
		const named = bodyOf(n) !== null || ts.isVariableDeclaration(n) || ts.isClassLike(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isPropertyDeclaration(n);
		if (named && n.name) names.unshift({ name: n.name.getText(), member: n.parent && ts.isClassLike(n.parent) });
	}
	if (names.length === 0) return "(top level)";
	return names[1]?.member ? `${names[0].name}.${names[1].name}` : names[0].name;
}

/** The name of the function or constant whose whole value `e` is, or null. */
function ownerOf(e) {
	let p = e.parent;
	while (isWrapper(p)) p = p.parent;
	if (ts.isReturnStatement(p) && ts.isBlock(p.parent) && p.parent.statements.length === 1 && bodyOf(p.parent.parent) !== null) return nameOf(p.parent.parent);
	if (ts.isArrowFunction(p) && bare(p.body) === e) return nameOf(p);
	if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name) && isTopLevel(p)) return p.name.text;
	return null;
}
const isTable = (e) => ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e);

const typeText = (t) => t.getText().replace(/\breadonly /gu, "").replace(/[\s;,]+/gu, " ").trim();

/** The small features of a normal form, for finding functions that are nearly the same: each part with its own parts. */
function featuresOf(form) {
	const out = new Map();
	const label = (f) => (f.op.startsWith("<") && f.op.endsWith(">") ? "$" : f.op);
	const visit = (f) => {
		if (f.parts.length > 0) {
			const key = `${label(f)}(${f.parts.map(label).join(",")})`;
			out.set(key, (out.get(key) ?? 0) + 1);
		}
		f.parts.forEach(visit);
	};
	visit(form);
	return out;
}

/** What a top-level symbol is about, for finding its relatives: the words of its name, its fields and what it uses. */
function traitsOf(d, value, form) {
	const words = d.name.text.replace(/([a-z\d])([A-Z])/gu, "$1 $2").toLowerCase().split(/[\s_]+/u);
	const traits = new Set(words.map((w) => `word ${w}`));
	if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d)) {
		const visit = (n) => {
			if (ts.isPropertySignature(n)) traits.add(typeText(n));
			ts.forEachChild(n, visit);
		};
		visit(d);
	} else if (!ts.isClassDeclaration(d) && !ts.isEnumDeclaration(d)) {
		const f = bodyOf(value) !== null ? form.functionOf(value) : ts.isExpression(value) ? form.norm(value) : null;
		for (const x of f?.facts ?? []) traits.add(x);
	}
	return traits;
}

/** Every piece of `sources` that can be compared. */
function collect(sources, root) {
	const program = programOf(sources, root);
	const checker = program.getTypeChecker();
	const form = normalizer(checker);
	const pieces = [];
	const functions = [];
	const types = { unions: [], choices: new Map(), expressions: new Map() };
	const texts = new Map();
	const regexes = new Map();
	const constants = new Set();
	const symbols = [];
	const exported = [];
	const used = new Set();
	const reads = new Set();
	const fields = [];

	const markRead = (symbol, set) => {
		for (const d of symbol?.declarations ?? []) set.add(d);
	};
	const isPlatform = (symbol) => {
		const d = symbol?.declarations?.[0];
		return d !== undefined && d.getSourceFile().fileName.includes("/node_modules/") && !EVERYDAY.has(d.parent.name?.text ?? d.name?.text);
	};

	for (const path of sources.keys()) {
		const file = program.getSourceFile(`${root}/${path}`);
		const siteOf = (node) => ({ file: path, name: placeOf(node), line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
		const piece = (first, last, f, owner, table = false) =>
			pieces.push({ ...siteOf(first), start: first.getStart(file), end: last.getEnd(), size: f.size, written: f.written, facts: f.facts, ...form.numbered(f), owner, table, code: file.text.slice(first.getStart(file), last.getEnd()) });

		const visitFunction = (n) => {
			const f = form.functionOf(n);
			const calls = new Set();
			const visitCall = (c) => {
				if (ts.isCallExpression(c) && ts.isPropertyAccessExpression(c.expression) && isPlatform(checker.getSymbolAtLocation(c.expression.name))) calls.add(`.${c.expression.name.text}()`);
				if (ts.isNewExpression(c) && isPlatform(checker.getSymbolAtLocation(c.expression))) calls.add(form.numbered(form.norm(c)).text.replace("NewExpression", "new "));
				ts.forEachChild(c, visitCall);
			};
			visitCall(n.body);
			functions.push({ ...siteOf(n), start: n.getStart(file), end: n.getEnd(), own: nameOf(n), size: f.size, facts: f.facts, features: featuresOf(f), calls });
		};
		const visitStatements = (list, holder) => {
			for (let i = 0; i < list.length; i++) {
				for (let j = i + 2; j <= Math.min(list.length, i + WINDOW); j++) {
					const owner = i === 0 && j === list.length && bodyOf(holder.parent) === holder ? nameOf(holder.parent) : null;
					const lines = form.statements(list.slice(i, j));
					// Statements that only work out one value are that value.
					const value = lines.length === 1 && lines[0].op === K[K.ReturnStatement] ? lines[0].parts[0] : null;
					piece(list[i], list[j - 1], value ?? make("block", lines), owner);
				}
			}
		};
		const visitType = (n) => {
			if (ts.isUnionTypeNode(n)) {
				const shapes = n.types.filter(ts.isTypeLiteralNode).map((t) => `{ ${t.members.map(typeText).sort().join(", ")} }`);
				if (shapes.length >= 2) types.unions.push({ ...siteOf(n), members: shapes });
				const words = n.types.every((t) => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)) ? n.types.map(typeText).sort() : [];
				if (words.length >= 3 && !ts.isTypeReferenceNode(n.parent)) group(types.choices, words.join(" | "), siteOf(n));
			}
			if (ts.isTypeReferenceNode(n) && DERIVED_TYPES.has(n.typeName.getText()) && n.typeArguments) group(types.expressions, typeText(n), siteOf(n));
		};
		const visitUse = (n) => {
			if (ts.isPropertyAccessExpression(n)) {
				const target = ts.isBinaryExpression(n.parent) && n.parent.left === n && n.parent.operatorToken.kind === K.EqualsToken;
				if (!target) markRead(checker.getSymbolAtLocation(n.name), reads);
			}
			if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
				const key = n.propertyName ?? n.name;
				if (ts.isIdentifier(key)) markRead(checker.getPropertyOfType(checker.getTypeAtLocation(n.parent), key.text), reads);
			}
			// The name of a declaration is no use of it; that of `module.name` and `{ name }` is.
			if (ts.isIdentifier(n) && (n.parent.name !== n || ts.isPropertyAccessExpression(n.parent) || ts.isShorthandPropertyAssignment(n.parent))) markRead(form.symbolOf(n), used);
		};
		const visitTop = (n) => {
			const isOffered = hasModifier(n, K.ExportKeyword) && !hasModifier(n, K.DefaultKeyword);
			for (const d of declarationsOf(n)) {
				const value = ts.isVariableDeclaration(d) && d.initializer ? bare(d.initializer) : d;
				symbols.push({ ...siteOf(d), traits: traitsOf(d, value, form) });
				if (isOffered) exported.push({ ...siteOf(d), node: d });
				if (ts.isVariableDeclaration(d) && ts.isStringLiteralLike(value)) constants.add(value.text);
				const siblings = fieldsOf(d);
				for (const m of siblings) fields.push({ ...siteOf(m), field: `${d.name.text}.${m.name.text}`, node: m, siblings });
			}
		};

		const visit = (n) => {
			visitUse(n);
			visitType(n);
			if (n.parent === file) visitTop(n);
			if (bodyOf(n) !== null) visitFunction(n);
			if (ts.isBlock(n)) visitStatements(n.statements, n);
			if (ts.isRegularExpressionLiteral(n)) group(regexes, n.text.replace(/\/[a-z]*$/u, "").replaceAll("[0-9]", "\\d"), siteOf(n));
			if (ts.isStringLiteralLike(n)) group(texts, n.text, siteOf(n));
			// `<Row task={task} />` in two views is the shared component at work, not a copy.
			if (ts.isExpression(n) && bare(n) === n && !ts.isIdentifier(n) && !ts.isJsxSelfClosingElement(n)) piece(n, n, form.norm(n), ownerOf(n), isTable(n));
			ts.forEachChild(n, visit);
		};
		visit(file);
	}
	return {
		pieces,
		functions,
		types,
		texts,
		regexes,
		constants,
		symbols,
		unusedExports: exported.filter((e) => !used.has(e.node)),
		unreadFields: fields.filter((f) => !reads.has(f.node) && f.siblings.some((s) => reads.has(s))),
	};
}

// ---- The rules -------------------------------------------------------------------------------------------------

const siteKey = (s) => `${s.file} ${s.name}`;
const bySite = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
const contains = (a, b) => a.file === b.file && a.start <= b.start && a.end >= b.end;
const apart = (a, b) => !contains(a, b) && !contains(b, a);

/** How much each of `traits` says, by how rare it is: the more of `sets` hold it, the less. */
function rarityOf(sets) {
	const users = new Map();
	for (const traits of sets) for (const x of traits) users.set(x, (users.get(x) ?? 0) + 1);
	const total = Math.max(sets.length, 512);
	const weight = (x) => Math.log2(total / (users.get(x) ?? 1));
	const sum = (traits) => [...traits].reduce((n, x) => n + weight(x), 0);
	return { users, weight, sum };
}

/** Splits pieces with one normal form where they name different fields: `state.tags` and `state.habits` are two things. */
function byField(list) {
	const alike = (a, b) => a.held.every((field, i) => !field || !b.held[i] || field === b.held[i]);
	const out = [];
	for (const p of list) {
		const same = out.find((known) => known.every((q) => alike(p, q)));
		if (same === undefined) out.push([p]);
		else same.push(p);
	}
	return out;
}

/** Pieces with one normal form. The largest pieces come first; what lies inside a reported one is not reported again. */
function copies(pieces, rarity) {
	const groups = new Map();
	for (const p of pieces) if (p.size >= LIMITS.table.size) group(groups, p.text, p);
	const found = [];
	for (const list of [...groups.values()].flatMap(byField)) {
		if (list.length < 2) continue;
		const sites = list.filter((p, i) => !list.slice(0, i).some((q) => q.file === p.file && q.end > p.start && p.end > q.start));
		if (sites.length < 2) continue;
		const says = rarity.sum(sites[0].facts);
		const owned = sites.some((p) => p.owner !== null);
		const limit = owned ? (sites[0].table ? LIMITS.table : LIMITS.owned) : LIMITS.unnamed;
		if (limit === LIMITS.table && [...sites[0].facts].filter((x) => !/^[.#]/u.test(x)).length < limit.words) continue;
		// Using one constant in two places is no copy: one of the places has to write the expression out.
		if (Math.max(...sites.map((p) => p.written)) < limit.size) continue;
		if (says >= limit.rarity * SLACK) found.push({ rule: "copy", firm: says >= limit.rarity, size: sites[0].size, sites, code: sites[0].code });
	}
	found.sort((a, b) => b.size - a.size);
	const kept = [];
	for (const f of found) {
		const covers = (k, site) => (k.firm || !f.firm) && k.sites.some((c) => contains(c, site));
		if (!f.sites.every((site) => kept.some((k) => covers(k, site)))) kept.push(f);
	}
	return kept;
}

/** Every two of `list` that do not lie in one another. */
function* pairsOf(list) {
	for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (apart(list[i], list[j])) yield [list[i], list[j]];
}

function similar(functions) {
	const { weight } = rarityOf(functions.map((f) => f.features.keys()));
	const sum = (features, count) => [...features].reduce((total, [x, n]) => total + count(x, n) * weight(x), 0);
	const named = functions.filter((f) => f.own !== null && f.size >= LIMITS.similar.size).map((f) => ({ ...f, total: sum(f.features, (_, n) => n) }));
	const found = [];
	for (const [a, b] of pairsOf(named)) {
		// The most two functions of such different length could share; this spares the slow comparison.
		if (2 * Math.min(a.total, b.total) < LIMITS.similar.score * SLACK * (a.total + b.total)) continue;
		const score = (2 * sum(a.features, (x, n) => Math.min(n, b.features.get(x) ?? 0))) / (a.total + b.total);
		if (score >= LIMITS.similar.score * SLACK) found.push({ rule: "similar", firm: score >= LIMITS.similar.score, size: Math.min(a.size, b.size), sites: [a, b], code: `${a.own} and ${b.own}` });
	}
	return found;
}

function platform(functions) {
	const { calls, users: most, share, size } = LIMITS.platform;
	const { users, sum } = rarityOf(functions.map((f) => f.calls));
	const rare = (list) => list.filter((c) => users.get(c) <= most);
	const found = [];
	for (const [a, b] of pairsOf(functions.filter((f) => rare([...f.calls]).length >= calls))) {
		const shared = [...a.calls].filter((c) => b.calls.has(c));
		const smaller = Math.min(a.size, b.size);
		if (smaller <= size && rare(shared).length >= calls && sum(shared) >= share * Math.min(sum(a.calls), sum(b.calls))) found.push({ rule: "platform", firm: true, size: smaller, sites: [a, b], code: shared.join(", ") });
	}
	return found;
}

/** What stands in more than one place, of a map from a text to its places. */
const repeated = (rule, places) => [...places].filter(([, sites]) => sites.length > 1).map(([code, sites]) => ({ rule, firm: true, size: sites.length, sites, code }));

function typeRules({ unions, choices, expressions }) {
	const found = [];
	for (let i = 0; i < unions.length; i++) {
		for (let j = i + 1; j < unions.length; j++) {
			const shared = unions[i].members.filter((m) => unions[j].members.includes(m));
			if (shared.length >= 2) found.push({ rule: "type", firm: true, size: shared.length, sites: [unions[i], unions[j]], code: shared.join(" | ") });
		}
	}
	return [...found, ...repeated("type", choices), ...repeated("type", expressions)];
}

function literalRules({ constants, texts, regexes }) {
	const isSentence = (text) => constants.has(text) && text.length >= LIMITS.sentence && text.includes(" ");
	return [...repeated("text", [...texts].filter(([text]) => isSentence(text))), ...repeated("text", [...regexes].filter(([text]) => text.length >= LIMITS.regex))];
}

/** One finding per rule and set of places: two functions that share three pieces are one finding. */
function merged(found) {
	const out = new Map();
	for (const f of found) {
		const sites = f.sites.map(({ file, name, line }) => ({ file, name, line })).sort(bySite);
		const key = `${f.rule}: ${sites.map(siteKey).sort().join(" + ")}`;
		const known = out.get(key);
		if (known === undefined) out.set(key, { rule: f.rule, firm: f.firm, size: f.size, sites, code: f.code.replace(/\s+/gu, " ").slice(0, 160) });
		else {
			known.size += f.size;
			known.firm ||= f.firm;
		}
	}
	return [...out.values()];
}

/**
 * Everything written twice in `sources` (path from the root -> text). `isUsedElsewhere` says whether a name appears
 * outside src/ (tests, scripts), where an export may have its only reader.
 */
export function findDuplicates(sources, root, isUsedElsewhere = () => false) {
	// TypeScript names every file with "/", also on Windows.
	const all = collect(sources, root.replaceAll("\\", "/"));
	const taken = new Set();
	const pairOf = (a, b) => `${siteKey(a)}|${siteKey(b)}`;
	const take = (list) => {
		const fresh = list.filter((f) => !taken.has(pairOf(f.sites[0], f.sites[1])));
		for (const f of fresh) if (f.firm) for (const a of f.sites) for (const b of f.sites) taken.add(pairOf(a, b));
		return fresh;
	};
	const code = [copies(all.pieces, rarityOf(all.functions.map((f) => f.facts))), similar(all.functions), platform(all.functions)].flatMap(take);
	const unused = all.unusedExports.filter((e) => !isUsedElsewhere(e.name)).map((e) => ({ rule: "unused", firm: true, size: 1, sites: [e], code: `export ${e.name}` }));
	return {
		findings: merged([...code, ...typeRules(all.types), ...literalRules(all), ...unused]),
		symbols: all.symbols,
		unreadFields: all.unreadFields,
	};
}

/** The symbols of `others` most like `symbol`, best first: they share its rarest words, types and names. */
export function relatives(symbol, others, count = 3) {
	const rarity = rarityOf([symbol, ...others].map((s) => s.traits));
	const own = rarity.sum(symbol.traits);
	return others
		.map((other) => ({ other, score: rarity.sum([...symbol.traits].filter((t) => other.traits.has(t))) / Math.sqrt(own * rarity.sum(other.traits) || 1) }))
		.filter((r) => r.score >= 0.15)
		.sort((a, b) => b.score - a.score)
		.slice(0, count)
		.map((r) => r.other);
}
