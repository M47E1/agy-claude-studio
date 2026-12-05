// A small JS lexer for source policies, not a syntax validator (node --check owns that).
// Keep offsets; ignore trivia and literal contents, but visit code inside template substitutions.
export function jsTokens(source) {
  const token = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\#![^\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[\w$]+|=>|\?\.|===?|!==?|\+\+|--|.)/gy;
  const regexp = /\/(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/y;
  const quasi = /(?:\\[\s\S]|[^`\\$]|\$(?!\{))*(`|\$\{|$)/y;
  const out = [];
  let i = 0;
  function template(start) {
    while (i < source.length) {
      quasi.lastIndex = i;
      const chunk = quasi.exec(source);
      i = quasi.lastIndex;
      if (chunk[1] !== '${') {
        if (chunk[1] && !source.slice(start, i).includes('${')) {
          out.push({ text: source.slice(start, i), at: start });
        } else {
          out.push({ text: '<template>', at: i - 1 });
        }
        break;
      }
      out.push({ text: '${', at: i - 2 });
      code(true);
    }
  }
  function code(substitution) {
    let depth = 0;
    while (i < source.length) {
      token.lastIndex = i;
      const start = i;
      let s = token.exec(source)[0];
      i = token.lastIndex;
      if (/^\s|^\/\/|^\/\*|^#!/.test(s)) continue;
      if (s === '`') { template(start); continue; }
      if (s === '/' && /^(?:|return|throw|case|default|yield|await|=>|[({[=:;,!?&|]|of|\$\{)$/.test(out.at(-1)?.text || '')) {
        regexp.lastIndex = start;
        if (regexp.test(source)) { s = '<regexp>'; i = regexp.lastIndex; }
      }
      out.push({ text: s, at: start });
      if (s === '{') depth++;
      if (s === '}' && depth-- === 0 && substitution) return;
    }
  }
  code(false);
  return out;
}

export function diagnostic(file, source, at, hint) {
  const line = source.slice(0, Math.max(0, at)).split('\n').length;
  return `${file}:${line}: ${hint}`;
}

const blank = (s) => s.replace(/[^\n]/g, ' ');

// Walk selector text outside quoted attribute values; commas and spaces inside
// functional pseudo-classes are not selector/compound boundaries.
function inspectSelector(selector, report) {
  const structural = selector.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, blank);
  const stack = [];
  let subject = '';
  let brackets = 0;
  for (let i = 0; i < structural.length; i++) {
    const c = structural[i];
    if (!stack.length && (brackets || !/[\s,>+~()]/.test(c))) subject += selector[i];
    if (c === '[') brackets++;
    if (c === ']') brackets--;
    if (brackets) continue;
    if (!stack.length && /[\s,>+~]/.test(c)) subject = '';
    if (c === '(') {
      const has = structural.slice(Math.max(0, i - 4), i).toLowerCase() === ':has';
      if (has) {
        const base = subject.replace(/::?[\w-]+/g, '');
        if (!base || /^(?:html|body)(?=[.#\[]|$)|^\*$|^[a-z][a-z0-9]*$/i.test(base) ||
            /\.agy-sheet\b|\[data-testid\s*=\s*["']?aux-pane-split\b/i.test(base)) {
          report(i - 4, 'Anchor :has() on a narrow component or mark the element with data-ag-cs-* in JS.');
        }
        if (stack.some((f) => f.has)) report(i - 4, 'Replace nested :has() with a JS-set data attribute.');
      }
      stack.push({ i, has });
    } else if (c === ')') {
      const open = stack.pop();
      if (open?.has) {
        const args = structural.slice(open.i + 1, i);
        // An attribute operator (*=) isn't a universal element selector.
        const outsideAttrs = args.replace(/\\[\s\S]|\[[^\]]*\]/g, ' ');
        if (outsideAttrs.includes('*') || /\[\s*role\b/i.test(args) || /(?:^|,)\s*~/.test(outsideAttrs)) {
          report(open.i - 4, 'Remove wildcard, role or general-sibling matching inside :has().');
        }
      }
    }
  }
}

const cssStringsOrComments = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?(?:\*\/|$)/g;

function inspectHtmlGates(selector, report) {
  // Combinators and selector-list commas end a compound. Pseudo-class arguments
  // have their own compounds: a gate in :not(...) must not satisfy the outer html.
  const parents = [];
  let compound = null, attrStart = -1;
  function finish() {
    if (compound?.on && !compound.gated) {
      report(compound.at, 'Gate html[data-ag-cs-*="on"] rules with html[data-ag-cs-style] so disable/teardown disengages cleanly.');
    }
    compound = null;
  }
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?(?:\*\/|$)|\\[\s\S]|[\w-]+|\s+|\|\||[\s\S]/g;
  for (const { 0: token, index } of selector.matchAll(tokens)) {
    if (token.startsWith('/*')) continue;
    if (attrStart !== -1) {
      if (token === ']') {
        if (compound.html) {
          const attr = selector.slice(attrStart, index + 1).replace(cssStringsOrComments, (s) => s.startsWith('/') ? ' ' : s);
          if (/^\[\s*data-ag-cs-style\s*\]$/i.test(attr)) compound.gated = true;
          if (/^\[\s*data-ag-cs-[\w-]+\s*=\s*(?:"on"|'on'|on)\s*(?:[is]\s*)?\]$/i.test(attr)) compound.on = true;
        }
        attrStart = -1;
      }
    } else if (token === '(') {
      parents.push(compound);
      compound = null;
    } else if (token === ')') {
      finish();
      compound = parents.pop() || null;
    } else if (/^(?:\s+|[,>+~]|\|\|)$/.test(token)) {
      finish();
    } else {
      compound ||= { html: /^html$/i.test(token), at: index };
      if (token === '[') attrStart = index;
    }
  }
  finish();
}

export function checkCss(source, file = 'src/style.css') {
  const errors = [];
  const css = source.replace(cssStringsOrComments, (s) => s.startsWith('/*') ? blank(s) : s);
  // Quotes may contain rule delimiters. Keep offsets into the original stylesheet.
  const structure = css.replace(cssStringsOrComments, blank);
  // Scan selector spans linearly between { } ; delimiters so long blanked strings never backtrack.
  let segStart = 0;
  for (let i = 0; i < structure.length; i++) {
    const ch = structure[i];
    if (ch === '}' || ch === ';') {
      segStart = i + 1;
      continue;
    }
    if (ch !== '{') continue;
    const mIndex = segStart;
    const end = i;
    segStart = i + 1;
    if (end <= mIndex) continue;
    const selector = css.slice(mIndex, end);
    if (selector.trimStart().startsWith('@')) continue;
    const report = (at, hint) => errors.push(diagnostic(file, source, mIndex + at, hint));
    inspectHtmlGates(source.slice(mIndex, end), report);
    inspectSelector(selector, report);
    const closeIdx = structure.indexOf('}', end + 1);
    const body = css.slice(end + 1, closeIdx === -1 ? css.length : closeIdx);
    const star = /(?:^|[\s,>+~])(\*)\s*(?=,|$)/g;
    for (const u of selector.matchAll(star)) {
      if (/(?:^|;)\s*scrollbar-width\s*:/i.test(body) ||
          /html\[data-ag-cs-style\]\s*\*\s*$/i.test(selector.slice(0, u.index + u[0].length))) {
        report(u.index + u[0].indexOf('*'), 'Target a marked scroll container, not every descendant.');
      }
    }
  }
  return errors;
}

export function checkCSharp(source, file = 'installer/source.cs') {
  const errors = [];
  // Verbatim literals double quotes; regular literals and chars use backslash escapes.
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|(?:\$@|@\$|@)"(?:""|[^"])*"|\$?"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g, (s, at) => {
    if (/^(?:\$@?|@\$)"/.test(s)) errors.push(diagnostic(file, source, at, 'Use string.Format or concatenation instead of interpolated C# strings.'));
    return blank(s);
  });
  for (const m of code.matchAll(/\?\.|\?\[|\?\?=|\bnameof\s*\(|\busing\s+(?:static|var)\b|\bout\s+var\b|\bnew\s*\(\s*\)|\bis\s+[\w.<>]+[ \t]+(?!as\b|is\b)[a-zA-Z_]\w*/g)) {
    if (/^new/.test(m[0]) && /\bwhere\s+\w+\s*:[^;{}()]*$/.test(code.slice(0, m.index))) continue;
    errors.push(diagnostic(file, source, m.index, 'Rewrite ' + m[0].trim() + ' using C# 5 syntax.'));
  }
  // A member has a return type and name at declaration level. Lambdas in
  // assignments, arguments and return statements are expressions, not members.
  const member = /(?:^|[;{}\n])\s*(?:\[[^\]\n]+\]\s*)*(?!return\b|throw\b|async\s+\w+\s*=>)(?:[\w.]+(?:\s*<[^;{}()=]+>)?(?:\s*\[\s*\])?\??\s+)+[\w.]+(?:<[\w,\s]+>)?\s*(?:\([^;{}()]*\)|\[[^\]]+\])?\s*=>/g;
  for (const m of code.matchAll(member)) {
    errors.push(diagnostic(file, source, m.index + m[0].lastIndexOf('=>'), 'Use a C# 5 method body or property getter instead of an expression-bodied declaration.'));
  }
  return errors;
}
