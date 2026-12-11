import { Schema, Node } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { applyStylesTimeBatched } from './index';
import { setStyles } from './customStyle';
import { applyStyle, getCustomStyleCommands, updateDocument } from './CustomStyleCommand';
import { IndentCommand } from '@modusoperandi/licit-ui-commands';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: {
      attrs: {
        styleName: { default: null },
        indent: { default: null },
        align: { default: null },
        id: { default: null },
        lineSpacing: { default: null },
        paragraphSpacingAfter: { default: null },
        paragraphSpacingBefore: { default: null },
        overriddenIndent: { default: null },
        overriddenIndentValue: { default: null },
        hangingIndent: { default: null },
        indentPosition: { default: null },
      },
      content: 'text*',
      group: 'block',
    },
    ordered_list: {
      attrs: {
        indent: { default: 0 },
        start: { default: 1 },
        counterReset: { default: null },
        following: { default: null },
        name: { default: null },
      },
      content: 'list_item+',
      group: 'block',
    },
    list_item: {
      content: 'paragraph block*',
      defining: true,
    },
    text: { inline: true },
  },
  marks: {
    'mark-text-selection': {
      attrs: { id: { default: null } },
      inclusive: false,
    },
  },
});

function paragraph(styleName: string, text: string, indent: number | string) {
  return schema.node('paragraph', { styleName, indent }, [schema.text(text)]);
}

function list(indent: number, styleName: string, text: string, paragraphIndent: number | string) {
  return schema.node('ordered_list', { indent }, [
    schema.node('list_item', null, [paragraph(styleName, text, paragraphIndent)]),
  ]);
}


function multiItemList(indent: number, levels: number[]) {
  return schema.node('ordered_list', { indent }, levels.map((level, index) =>
    schema.node('list_item', null, [
      paragraph(`level${level}`, `multi ${index} ` + 'x'.repeat(60), level),
    ])
  ));
}

function topLevelLists(doc: Node): Node[] {
  const lists: Node[] = [];
  doc.forEach((child) => {
    if (child.type.name === 'ordered_list') {
      lists.push(child);
    }
  });
  return lists;
}

describe('custom-style initialization over multi-level ordered lists', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    setStyles([
      { styleName: 'Normal', styles: {} },
      { styleName: 'level1', styles: { indent: '1', isLevelbased: false } },
      { styleName: 'level2', styles: { indent: '2', isLevelbased: false } },
    ]);
  });

  it('applies absolute style indents without throwing or corrupting list positions', () => {
    const levels = [1, 2, 2, 1, 1, 2, 1, 1];
    const documentNode = schema.node('doc', null, [
      ...levels.map((level, index) =>
        list(7, `level${level}`, `item ${index} ` + 'x'.repeat(80), level)
      ),
      paragraph('level1', 'tail', 1),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });

    const result = applyStylesTimeBatched(state, 0, 10000);

    const lists = topLevelLists(result.tr.doc);
    expect(lists.map((node) => node.attrs.indent)).toEqual([1, 2, 1, 2, 1]);
    expect(lists.map((node) => node.childCount)).toEqual([1, 2, 2, 1, 2]);
    expect(lists.every((node) => typeof node.attrs.indent === 'number')).toBe(true);
    expect(result.tr.doc.textContent).toContain('tail');
  });

  it('splits a corrupted multi-item list into the absolute levels declared by each paragraph style', () => {
    const documentNode = schema.node('doc', null, [
      multiItemList(7, [1, 2, 2, 1]),
      paragraph('level1', 'tail', 1),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });

    const result = applyStylesTimeBatched(state, 0, 10000);

    const lists = topLevelLists(result.tr.doc);
    expect(lists.map((node) => node.attrs.indent)).toEqual([1, 2, 1]);
    expect(lists.map((node) => node.childCount)).toEqual([1, 2, 1]);
    expect(result.tr.doc.textContent).toContain('tail');
  });

  it('continues reverse batches without skipping or re-corrupting multi-level list items', () => {
    const documentNode = schema.node('doc', null, [
      multiItemList(7, [1, 2, 2, 1]),
      ...[{ level: 1, index: 0 }, { level: 2, index: 1 }, { level: 2, index: 2 }, { level: 1, index: 3 }].map(({ level, index }) =>
        list(7, `level${level}`, `chunk ${index} ` + 'x'.repeat(40), level)
      ),
      paragraph('level1', 'tail', 1),
    ]);
    let state = EditorState.create({ schema, doc: documentNode });
    let endPos: number | undefined;
    let result;

    for (let batch = 0; batch < 20; batch++) {
      result = applyStylesTimeBatched(state, 0, 0, endPos);
      if (result.done) break;
      endPos = result.lastPos;
      state = EditorState.create({ schema, doc: result.tr.doc });
    }

    expect(result.done).toBe(true);
    const lists = topLevelLists(result.tr.doc);
    expect(lists.map((node) => node.attrs.indent)).toEqual([1, 2, 1, 2, 1]);
    expect(lists.map((node) => node.childCount)).toEqual([1, 2, 2, 2, 1]);
    expect(result.tr.doc.textContent).toContain('tail');
  });

  it('does not change a list whose numeric indent already matches the absolute style target', () => {
    const documentNode = schema.node('doc', null, [
      list(1, 'level1', 'already correct', 1),
      paragraph('level1', 'tail', 1),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });

    const result = applyStylesTimeBatched(state, 0, 10000);

    expect(result.tr.docChanged).toBe(false);
    expect(result.tr.doc.toJSON()).toEqual(documentNode.toJSON());
  });

  it('does not rewrite legacy string paragraph indents when the style level is unchanged', () => {
    const documentNode = schema.node('doc', null, [
      list(2, 'level2', 'legacy list paragraph', '2'),
      paragraph('level2', 'legacy plain paragraph', '2'),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });

    const result = applyStylesTimeBatched(state, 0, 10000);

    expect(result.tr.docChanged).toBe(false);
    expect(result.tr.doc.toJSON()).toEqual(documentNode.toJSON());
  });

  it('writes numeric paragraph indents when the style actually changes the level', () => {
    const documentNode = schema.node('doc', null, [
      paragraph('level2', 'outdated indent', '1'),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });

    const result = applyStylesTimeBatched(state, 0, 10000);

    expect(result.tr.doc.firstChild.attrs.indent).toBe(2);
  });

  it('preserves an unchanged legacy overridden indent', () => {
    const documentNode = schema.node('doc', null, [
      schema.node('paragraph', {
        styleName: 'level2',
        indent: '2',
        overriddenIndent: true,
        overriddenIndentValue: '2',
      }, [schema.text('overridden paragraph')]),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });

    const result = applyStylesTimeBatched(state, 0, 10000);

    expect(result.tr.docChanged).toBe(false);
    expect(result.tr.doc.toJSON()).toEqual(documentNode.toJSON());
  });
});

function multiStyleList(indent: number, levels: number[]) {
  return schema.node('ordered_list', { indent }, levels.map((level, index) =>
    schema.node('list_item', null, [
      paragraph(`level${level}`, `multi ${index} ` + 'x'.repeat(60), level),
    ])
  ));
}

// Returns every non-empty paragraph with the indent chain of the lists
// enclosing it, in document order.
function listParagraphChains(doc: Node) {
  const rows: Array<{ chain: number[]; styleName: string; text: string }> = [];
  const walk = (node: Node, chain: number[]) => {
    if (node.type.name === 'ordered_list') {
      node.forEach((child) => walk(child, [...chain, node.attrs.indent]));
      return;
    }
    if (node.type.name === 'paragraph' && node.textContent.trim()) {
      rows.push({ chain, styleName: node.attrs.styleName, text: node.textContent.slice(0, 8) });
    }
    node.forEach((child) => walk(child, chain));
  };
  doc.forEach((child) => walk(child, []));
  return rows;
}

describe('level-based style indent command construction', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    setStyles([
      { styleName: 'Normal', styles: {} },
      { styleName: 'level1', styles: { indent: '1', isLevelbased: false } },
      { styleName: 'level2', styles: { indent: '2', isLevelbased: false } },
    ]);
  });

  it('builds exactly one indent command targeting the level when a level-based style also carries a dormant indent value', () => {
    const commands = getCustomStyleCommands({ indent: '3', isLevelbased: true, styleLevel: 4 });
    const indentCommands = commands.filter((command) => command instanceof IndentCommand);
    expect(indentCommands).toHaveLength(1);
    expect((indentCommands[0] as unknown as { _delta: number })._delta).toBe(4);
  });

  it('builds exactly one indent command targeting the specified indent when the style is not level-based', () => {
    const commands = getCustomStyleCommands({ indent: '3', isLevelbased: false, styleLevel: 4 });
    const indentCommands = commands.filter((command) => command instanceof IndentCommand);
    expect(indentCommands).toHaveLength(1);
    expect((indentCommands[0] as unknown as { _delta: number })._delta).toBe(3);
  });
});

describe('updateDocument over corrupted multi-item lists', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    setStyles([
      { styleName: 'Normal', styles: {} },
      { styleName: 'level1', styles: { indent: '1', isLevelbased: false } },
      { styleName: 'level2', styles: { indent: '2', isLevelbased: false } },
    ]);
  });

  it('re-applies an edited style to every matching paragraph at its correct absolute indent', () => {
    const documentNode = schema.node('doc', null, [
      multiStyleList(0, [1, 2, 1, 2, 1]),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });
    const style = { styleName: 'level1', styles: { indent: '1', isLevelbased: false } };

    const tr = updateDocument(state, state.tr, 'level1', style as never);

    const rows = listParagraphChains(tr.doc);
    expect(rows.map((row) => row.text)).toEqual(['multi 0 ', 'multi 1 ', 'multi 2 ', 'multi 3 ', 'multi 4 ']);
    rows.forEach((row) => {
      if (row.styleName === 'level1') {
        expect(row.chain[row.chain.length - 1]).toBe(1);
      } else {
        // The edited style is the only one re-applied; unstyled-by-it paragraphs
        // must remain in the original indent-0 segments rather than being
        // absorbed into restructured lists by stale positions.
        expect(row.chain[row.chain.length - 1]).toBe(0);
      }
    });
  });

  it('does not throw or drop content when earlier restructures invalidate later positions', () => {
    const documentNode = schema.node('doc', null, [
      multiStyleList(0, [1, 2, 1, 2, 1, 2, 1]),
    ]);
    const state = EditorState.create({ schema, doc: documentNode });
    const style = { styleName: 'level1', styles: { indent: '1', isLevelbased: false } };

    expect(() => updateDocument(state, state.tr, 'level1', style as never)).not.toThrow();
    const tr = updateDocument(state, state.tr, 'level1', style as never);
    for (let index = 0; index <= 6; index++) {
      expect(tr.doc.textContent).toContain(`multi ${index}`);
    }
  });
});

describe('manual multi-paragraph style application over corrupted lists', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    setStyles([
      { styleName: 'Normal', styles: {} },
      { styleName: 'level1', styles: { indent: '1', isLevelbased: false } },
      { styleName: 'level2', styles: { indent: '2', isLevelbased: false } },
    ]);
  });

  it('applies the style to every selected paragraph despite list restructuring position shifts', () => {
    const documentNode = schema.node('doc', null, [
      multiStyleList(0, [1, 2, 1, 2, 1]),
    ]);
    const state0 = EditorState.create({ schema, doc: documentNode });
    const state = state0.apply(
      state0.tr.setSelection(TextSelection.create(documentNode, 2, documentNode.content.size - 1))
    );
    const style = { styleName: 'level1', styles: { indent: '1', isLevelbased: false } };

    const tr = applyStyle(style as never, 'level1', state, state.tr);

    const rows = listParagraphChains(tr.doc);
    expect(rows.map((row) => row.text)).toEqual(['multi 0 ', 'multi 1 ', 'multi 2 ', 'multi 3 ', 'multi 4 ']);
    rows.forEach((row) => {
      expect(row.styleName).toBe('level1');
      expect(row.chain[row.chain.length - 1]).toBe(1);
    });
  });
});
