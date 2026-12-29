/**
 * Buttons never leave the card that holds them. On an open foldable, "Add Remote Server" and "Browse
 * Models" stuck out of Home's card: a row of two labelled buttons that could neither wrap nor shrink.
 * scripts/check-layout.mjs measures the real screen; this stops a new row like it from being written.
 */
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { render } from '@testing-library/react-native';
import ts from 'typescript';
import { Button } from '../../../src/components/Button';
import { ButtonRow } from '../../../src/components/ButtonRow';

const ROOT = path.resolve(__dirname, '../../..');

function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === '__tests__' ? [] : tsxFiles(full);
    return entry.name.endsWith('.tsx') ? [full] : [];
  });
}

/** The body of `name: { … }` in the file, or in a styles file beside it or one folder up. */
function styleBody(file: string, name: string): string | undefined {
  const dirs = [path.dirname(file), path.dirname(path.dirname(file))];
  const beside = dirs.flatMap(dir => fs.readdirSync(dir).filter(f => /styles?\.tsx?$/i.test(f)).map(f => path.join(dir, f)));
  for (const candidate of [file, ...beside]) {
    const found = new RegExp(`\\b${name}: \\{([^}]*)\\}`).exec(fs.readFileSync(candidate, 'utf8'));
    if (found) return found[1];
  }
  return undefined;
}

const attribute = (node: ts.JsxOpeningLikeElement, name: string): string | undefined =>
  node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name)?.initializer?.getText();

/** Rows of two or more labelled buttons that cannot wrap and whose buttons take no share of the width. */
function stiffRows(file: string, source: string): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const labelled = (node: ts.Node): ts.JsxSelfClosingElement[] => {
    if (ts.isJsxSelfClosingElement(node)) {
      const title = attribute(node, 'title');
      return node.tagName.getText() === 'Button' && title !== undefined && title !== '""' ? [node] : [];
    }
    if (ts.isJsxElement(node)) return [];
    // One button or the other, never both: count the longer side.
    if (ts.isConditionalExpression(node)) {
      const [yes, no] = [labelled(node.whenTrue), labelled(node.whenFalse)];
      return yes.length > no.length ? yes : no;
    }
    return node.getChildren().flatMap(labelled);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === 'View') {
      const buttons = node.children.flatMap(labelled);
      const style = attribute(node.openingElement, 'style') ?? '';
      const body = [...style.matchAll(/styles\.(\w+)/g)].map(m => styleBody(file, m[1]) ?? '').join(' ') + style;
      const row = /flexDirection: 'row'|\.\.\.line\b/.test(body);
      const free = buttons.filter(button => attribute(button, 'style') === undefined);
      if (row && !/flexWrap/.test(body) && buttons.length > 1 && free.length > 1) {
        found.push(`${path.relative(ROOT, file)}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return found;
}

describe('buttons stay inside their card', () => {
  it('has no row of labelled buttons that can neither wrap nor share the width', () => {
    const files = [path.join(ROOT, 'src'), path.join(ROOT, 'pro')].filter(dir => fs.existsSync(dir)).flatMap(tsxFiles);
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap(file => stiffRows(file, fs.readFileSync(file, 'utf8')))).toEqual([]);
  });

  it('finds the row that broke Home', () => {
    const row = (style: string) =>
      `const a = <View style={${style}}><Button title="Add Remote Server" /><Button title="Browse Models" /></View>;`;
    const file = path.join(ROOT, 'src/components/Button.tsx');
    expect(stiffRows(file, row("{ flexDirection: 'row' }"))).toHaveLength(1);
    expect(stiffRows(file, row("{ flexDirection: 'row', flexWrap: 'wrap' }"))).toHaveLength(0);
  });

  it('keeps a button no wider than its holder and lets its label wrap', () => {
    const ui = render(<Button title="Einen Computer in deinem Netzwerk hinzufügen" onPress={() => undefined} testID="b" />);
    expect(StyleSheet.flatten(ui.getByTestId('b').props.style)).toMatchObject({ maxWidth: '100%' });
    expect(StyleSheet.flatten(ui.getByText(/^Einen/).props.style)).toMatchObject({ flexShrink: 1 });
  });

  it('puts buttons that do not fit side by side on lines of their own', () => {
    const ui = render(<ButtonRow testID="row"><Text>One</Text><Text>Two</Text></ButtonRow>);
    expect(StyleSheet.flatten(ui.getByTestId('row').props.style)).toMatchObject({ flexWrap: 'wrap' });
    expect(ui.getByText('One')).toBeTruthy();
    expect(ui.getByText('Two')).toBeTruthy();
  });
});
