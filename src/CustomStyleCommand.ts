import {
  EditorState,
  TextSelection,
  Selection,
  Transaction,
} from 'prosemirror-state';
import { Transform } from 'prosemirror-transform';
import { CellSelection } from 'prosemirror-tables';
import { EditorView } from 'prosemirror-view';
import { Node, Fragment, Schema, Mark, MarkType } from 'prosemirror-model';
import { UICommand } from '@modusoperandi/licit-doc-attrs-step';
import {
  atViewportCenter,
  createPopUp,
  MarkToggleCommand,
  TextColorCommand,
  TextHighlightCommand,
  FontTypeCommand,
  FontSizeCommand,
  TextLineSpacingCommand,
  TextAlignCommand,
  IndentCommand,
  getLineSpacingValue,
  isColumnCellSelected,
  getSelectedCellPositions,
  findParagraphsInNode
} from '@modusoperandi/licit-ui-commands';
import { AlertInfo } from './ui/AlertInfo';
import { CustomStyleEditor } from './ui/CustomStyleEditor';
import { ParagraphSpacingCommand } from './ParagraphSpacingCommand';
import {
  removeTextAlignAndLineSpacing,
  clearCustomStyleAttribute,
} from './clearCustomStyleMarks';
import {
  getCustomStyleByName,
  getCustomStyleByLevel,
  isPreviousLevelExists,
  setStyles,
  saveStyle,
  getStylesAsync,
  addStyleToList,
  registerStyleCacheInvalidator,
} from './customStyle';
import type { Style } from './StyleRuntime';
import {
  MARKSTRONG,
  MARKEM,
  MARKTEXTCOLOR,
  MARKFONTSIZE,
  MARKFONTTYPE,
  MARKSTRIKE,
  MARKSUPER,
  MARKSUB,
  MARKTEXTHIGHLIGHT,
  MARKUNDERLINE,
} from './MarkNames';
import { PARAGRAPH } from './NodeNames';
import {
  RESERVED_STYLE_NONE,
  RESERVED_STYLE_NONE_NUMBERING,
} from './CustomStyleNodeSpec';
import JSONEditor from './ui/JSONEditor';
export const STRONG = 'strong';
export const EM = 'em';
export const COLOR = 'color';
export const FONTSIZE = 'fontSize';
export const FONTNAME = 'fontName';
export const STRIKE = 'strike';
export const SUPER = 'super';
export const TEXTHL = 'textHighlight';
export const UNDERLINE = 'underline';
export const ALIGN = 'align';
export const LHEIGHT = 'lineHeight';
export const SAFTER = 'paragraphSpacingAfter';
export const SBEFORE = 'paragraphSpacingBefore';
export const ATTR_OVERRIDDEN = 'overridden';
export const INDENT = 'indent';
export const NUMBERING = 'hasNumbering';
export const LEVELBASEDINDENT = 'isLevelbased';
export const LEVEL = 'styleLevel';
export const BOLDPARTIAL = 'boldPartial';
const MISSED_HEIRACHY_ELEMENT = {
  isAfter: '',
  attrs: { styleName: '', styleLevel: 0 },
  previousLevel: '',
  startPos: '',
};
const nodesAfterSelection = [];
const nodesBeforeSelection = [];
const selectedNodes = [];

// Per-styleName caches for commands and marks. Since styles do not change
// after editor load (and rare edits trigger invalidation via
// registerStyleCacheInvalidator), these avoid recreating command/mark objects
// on every applyStyleEx call (once per paragraph in the document).
let styleCommandsCache = new Map<string, UICommand[]>();
let styleMarksCache = new Map<string, Mark[]>();

// Register invalidation callback so caches are cleared when styles change.
registerStyleCacheInvalidator(() => {
  styleCommandsCache = new Map<string, UICommand[]>();
  styleMarksCache = new Map<string, Mark[]>();
});

// Cached wrapper: returns the command list for a styleName, creating and
// caching it on first access. Falls back to direct creation if no styleName.
function getCachedStyleCommands(styleName: string, customStyle): UICommand[] {
  if (!styleName) {
    return getCustomStyleCommands(customStyle);
  }
  let commands = styleCommandsCache.get(styleName);
  if (!commands) {
    commands = getCustomStyleCommands(customStyle);
    styleCommandsCache.set(styleName, commands);
  }
  return commands;
}

// Cached wrapper: returns the mark array for a styleName+schema, creating and
// caching it on first access.
function getCachedMarksByStyleName(
  styleName: string,
  schema: Schema
): Mark[] {
  if (!styleName) {
    return getMarkByStyleName(styleName, schema);
  }
  let marks = styleMarksCache.get(styleName);
  if (!marks) {
    marks = getMarkByStyleName(styleName, schema);
    styleMarksCache.set(styleName, marks);
  }
  return marks;
}

function getCustomStyleCommandsEx(
  customStyle,
  property: string,
  commands: UICommand[]
): UICommand[] {
  switch (property) {
    case STRONG:
      // [FS] IRAD-1043 2020-10-23
      // Issue fix : unselect a style when creating a new style
      // and that unselected styles also applied in selected paragraph
      if (customStyle[property]) commands.push(new MarkToggleCommand('strong'));
      break;

    case EM:
      // [FS] IRAD-1043 2020-10-23
      // Issue fix : unselect a style when creating a new style
      // and that unselected styles also applied in selected paragraph
      if (customStyle[property]) commands.push(new MarkToggleCommand('em'));
      break;

    case COLOR:
      commands.push(new TextColorCommand(customStyle[property]));
      break;

    case FONTSIZE:
      commands.push(new FontSizeCommand(Number(customStyle[property])));
      break;

    case FONTNAME:
      commands.push(new FontTypeCommand(customStyle[property]));
      break;

    case STRIKE:
      // [FS] IRAD-1043 2020-10-23
      // Issue fix : unselect a style when creating a new style
      // and that unselected styles also applied in selected paragraph
      if (customStyle[property]) commands.push(new MarkToggleCommand('strike'));
      break;

    case SUPER:
      commands.push(new MarkToggleCommand('super'));
      break;

    case TEXTHL:
      commands.push(new TextHighlightCommand(customStyle[property]));
      break;

    case UNDERLINE:
      // [FS] IRAD-1043 2020-12-15
      // Issue fix: user unselect Underline from a existing custom style, it didn't reflect in editor
      if (customStyle[property])
        commands.push(new MarkToggleCommand('underline'));
      break;

    case ALIGN:
      commands.push(new TextAlignCommand(customStyle[property]));
      break;

    case LHEIGHT:
      commands.push(new TextLineSpacingCommand(customStyle[property]));
      break;

    // [FS] IRAD-1100 2020-11-05
    // Add in leading and trailing spacing (before and after a paragraph)
    case SAFTER:
      commands.push(new ParagraphSpacingCommand(customStyle[property], true));
      break;

    case SBEFORE:
      commands.push(new ParagraphSpacingCommand(customStyle[property], false));
      break;
    case INDENT:
      // When "Based On Level" is selected the level-based command below is
      // authoritative; the indent property is only a dormant leftover of the
      // "Specified" radio option and must not produce a competing command.
      if (!customStyle[LEVELBASEDINDENT] && 0 < customStyle[property]) {
        commands.push(new IndentCommand(Number(customStyle[property]), { mode: 'absolute' }));
      }
      break;

    case LEVELBASEDINDENT:
      // [FS] IRAD-1162 2021-1-25
      // Bug fix: indent not working along with level
      if (customStyle[property] && customStyle[LEVEL] && Number(customStyle[LEVEL]) > 0) {
        commands.push(new IndentCommand(Number(customStyle[LEVEL]), { mode: 'absolute' }));
      }
      break;
    default:
      break;
  }

  return commands;
}

// [FS] IRAD-1042 2020-10-01
// Creates commands based on custom style JSon object
export function getCustomStyleCommands(customStyle) {
  let commands: UICommand[] = [];
  for (const property in customStyle) {
    commands = getCustomStyleCommandsEx(customStyle, property, commands);
  }
  commands.sort((a, b) => {
    if (
      a.constructor.name === 'MarkToggleCommand' &&
      b.constructor.name !== 'MarkToggleCommand'
    ) {
      return 1; // Move `a` to the end.
    }
    if (
      a.constructor.name !== 'MarkToggleCommand' &&
      b.constructor.name === 'MarkToggleCommand'
    ) {
      return -1; // Keep `b` at the end.
    }
    return 0; // Keep relative order if both are the same type.
  });
  return commands;
}

export class CustomStyleCommand extends UICommand {
  isActive(): boolean {
    return true;
  }

  waitForUserInput() {
    return Promise.resolve(undefined);
  }
  executeWithUserInput(): boolean {
    return false;
  }
  cancel(): void {
    //ignore
  }
  executeCustom(state: EditorState, tr: Transform): Transform {
    return tr;
  }

  executeCustomStyleForTable(state: EditorState, tr: Transform): Transform {
    return tr;
  }

  _customStyleName: string;
  _customStyle;
  _styleNameToCreate;
  _popUp = null;
  _level = 0;

  constructor(
    customStyle,
    customStyleName: string,
    styleNameToCreate?: string
  ) {
    super();
    this._customStyle = customStyle;
    this._customStyleName = customStyleName;
    this._styleNameToCreate = styleNameToCreate;
  }

  renderLabel = () => {
    return this._customStyleName;
  };

  isEmpty = (obj) => {
    for (const key in obj) {
      if (Object.hasOwn(obj, key)) {
        return false;
      }
    }
    return true;
  };

  isStyleEnabled = (
    state: EditorState,
    _view: EditorView,
    menuTitle: string
  ): boolean => {
    // [FS] IRAD-1053 2020-10-22
    // Disable the Clear style menu when no styles applied to a paragraph
    return !(
      'clearstyle' === menuTitle &&
      RESERVED_STYLE_NONE === this.isCustomStyleApplied(state)
    );
  };

  // [FS] IRAD-1053 2020-10-22
  // returns the applied style of a paragraph
  isCustomStyleApplied(editorState: EditorState) {
    const { selection, doc } = editorState;
    const { from, to } = selection;
    let customStyleName = RESERVED_STYLE_NONE;
    doc.nodesBetween(from, to, (node) => {
      if (node.attrs.styleName) {
        customStyleName = node.attrs.styleName;
      }
    });
    return customStyleName;
  }

  executeClearStyle(
    state: EditorState,
    dispatch?: (tr: Transform | Transaction) => void,
    node?,
    startPos?: number,
    endPos?: number,
    newattrs?,
    selection?: Selection
  ) {
    let done = false;
    let tr = this.clearCustomStyles(state.tr.setSelection(selection), state);

    hasMismatchHeirarchy(state, tr, node, startPos, endPos);
    // [FS] IRAD-1480 2021-06-25
    // Indenting not remove when clear style is applied
    // FIX: cannot assign to readonly property styleName of object.
    const newAttrs = { ...node.attrs };
    if (newAttrs) {
      newAttrs['styleName'] = RESERVED_STYLE_NONE;
      newAttrs['id'] = '';
      // [FS] IRAD-1414 2021-07-12
      // FIX: Applied number/bullet list removes when 'Clear Style'
      const isOverriddenIndent = newAttrs.overriddenIndent ?? null;
      newAttrs['indent'] = isOverriddenIndent ? newAttrs.indent : 0;
      newAttrs['overriddenIndent'] = isOverriddenIndent;
      newAttrs['overriddenIndentValue'] = isOverriddenIndent
        ? newAttrs.overriddenIndentValue
        : null;
      if (newAttrs.hangingIndent) {
        newAttrs['hangingIndent'] = null;
        newAttrs['indentPosition'] = null;
      }
      tr = tr.setNodeMarkup(startPos, undefined, newAttrs);
    }

    tr = removeTextAlignAndLineSpacing(tr, state.schema);
    if (dispatch && tr.docChanged) {
      dispatch(tr);
      done = true;
    }
    return done;
  }

  execute = (
    state: EditorState,
    dispatch?: (tr: Transform) => void,
    view?: EditorView,
    event?: KeyboardEvent | MouseEvent
  ): boolean => {
    let tr = state.tr;
    const { selection } = state;
    const startPos = selection.$from.before(
      selection.$from.depth === 0 ? 1 : selection.$from.depth
    );
    const endPos = selection.$to?.end();
    const node = getNode(state, startPos, endPos, tr);
    const newattrs = { ...(node ? node.attrs : {}) };
    let isValidated = true;
    if ('newstyle' === this._customStyle) {
      this.editWindow(state, view, 0);
      return false;
    } else if ('editall' === this._customStyle) {
      if (event && event.ctrlKey) {
        this.jsonEditor(view);
      } else {
        this.editWindow(state, view, 3);
      }
      return false;
    }
    // [FS] IRAD-1053 2020-10-08
    // to remove the custom styles applied in the selected paragraph
    else if (
      'clearstyle' === this._customStyle ||
      RESERVED_STYLE_NONE === this._customStyle
    ) {
      return this.executeClearStyle(
        state,
        dispatch,
        node,
        startPos,
        endPos,
        newattrs,
        selection
      );
    } else if ('reset' === this._customStyle) {
      this.resetNumber(state, dispatch, startPos, newattrs);
      return false;
    }

    // [FS] IRAD-1213 2020-02-23
    // validating the appropariate styles with corresponding levels are defined
    // if no levels are defined no operation
    //
    if (
      hasMismatchHeirarchy(
        state,
        tr,
        node,
        startPos,
        endPos,
        this._customStyle ? this._customStyle.styleName : ''
        // this._customStyle ? (this._customStyle as Style).styleName : ''
      )
    ) {
      isValidated = checkLevlsAvailable();
    }
    if (isValidated) {
      tr = applyStyle(
        this._customStyle,
        'Default' === this._customStyle.styleName
          ? 'Normal'
          : this._customStyle.styleName,
        state,
        tr
      ) as Transaction;
      if (tr.docChanged || tr.storedMarksSet) {
        const event = new KeyboardEvent('keydown', {
          keyCode: 0,
          bubbles: true,
        });
        view.dom?.dispatchEvent(event);
        dispatch?.(tr);
        return true;
      }
    } else {
      this.showAlert();
    }

    return false;
  };

  showAlert() {
    const anchor = null;
    this._popUp = createPopUp(
      AlertInfo,
      {
        content:
          'This Numberings breaks heirarchy, Previous levels are missing ',
        title: 'Style Error!!!',
      },
      {
        anchor,
        position: atViewportCenter,
        onClose: () => {
          if (this._popUp) {
            this._popUp = null;
          }
        },
      }
    );
  }

  // [FS] IRAD-1053 2020-12-17
  // to clear the custom styles in the selected paragraph
  clearCustomStyles(tr: Transform, editorState: EditorState) {
    const { selection, doc } = editorState;
    // [FS] IRAD-1495 2021-06-25
    // FIX: Clear style not working on multi select paragraph
    const from = selection.$from.before(
      selection.$from.depth === 0 ? 1 : selection.$from.depth
    );
    const to = selection.$to?.end();
    let _from = from;
    let _to = to;
    tr = removeHangingIndentMark(_from, _to, tr);
    doc.nodesBetween(from, to, (node) => {
      if (
        node.attrs.styleName &&
        node.attrs.styleName !== RESERVED_STYLE_NONE
      ) {
        // Check for overridden marks in text nodes inside the paragraph
        node.forEach((child) => {
          if (child.isText && child.marks.length > 0) {
            const marksToRemove = child.marks.filter(
              (mark) => mark.attrs.overridden !== true
            );
            _to = _from + child.nodeSize;
            if (marksToRemove.length > 0) {
              marksToRemove.forEach((mark) => {
                if ('link' !== mark.type.name) {
                  tr = this.removeMarks(mark, tr, node, _from, _to);
                }
              });
            }
            _from = _to;
          }
        });
      }
    });
    return tr;
  }

  removeMarks(mark, tr: Transform, node: Node, from: number, to: number) {
    // reset the custom style name to NONE after remove the styles
    clearCustomStyleAttribute(node);
    tr = tr.removeMark(from, to, mark.type);
    return tr;
  }

  // shows the create style popup
  editWindow(state: EditorState, view: EditorView, mode: number) {
    const { dispatch } = view;
    const tr = state.tr;
    const doc = state.doc;

    this._popUp = createPopUp(
      CustomStyleEditor,
      this.createCustomObject(view, mode),
      {
        autoDismiss: false,
        position: atViewportCenter,
        onClose: (val) => {
          if (this._popUp) {
            this._popUp = null;
            //handle save style object part here
            if (undefined !== val) {
              // [FS] IRAD-1231 2021-03-02
              // Issue fix: The edited styles are not affected the document
              if (3 === mode) {
                // edit All
                val.forEach((style) => {
                  this.getCustomStyles(style, view);
                });
              } else {
                // new style
                this.createNewStyle(val, tr, state, dispatch, doc);
              }
            }
          }
          view.focus();
        },
      }
    );
  }
  jsonEditor(view: EditorView) {
    this._popUp = createPopUp(
      JSONEditor,
      {
        editorView: view,
      },
      {
        autoDismiss: false,
        modal: true,
        position: atViewportCenter,
        onClose: () => {
          if (this._popUp) {
            this._popUp = null;
            view.focus();
          }
        },
      }
    );
  }
  createNewStyle(
    val,
    tr: Transaction,
    state: EditorState,
    dispatch: (tr: Transaction) => void,
    doc: Node
  ) {
    delete val.editorView;
    // [FS] IRAD-1415 2021-06-02
    // Issue: Allow to create custom style numbering level 2 without level 1
    if (
      styleHasNumbering(val) &&
      !isValidHeirarchy(val.styleName, parseInt(val.styles.styleLevel))
    ) {
      this.showAlert();
    } else {
      saveStyle(val).then((result) => {
        //in bladelicitruntime, the response of the saveStyle() changed from list to a object
        //so need to add that style object to the current style list
        if (!Array.isArray(result)) {
          result = addStyleToList(result);
        }
        setStyles(result);
        // Issue fix: Created custom style Numbering not applied to paragraph.
        tr = tr.setSelection(TextSelection.create(doc, 0, 0));
        // Apply created styles to document
        const { selection } = state;
        const startPos = selection.$from.before(1);
        const endPos = selection.$to.after(1);
        const node = getNode(state, startPos, endPos, tr);
        // [FS] IRAD-1238 2021-03-08
        // Fix: Shows alert message 'This Numberings breaks hierarchy, Previous levels are missing' on create styles
        // if a numbering applied in editor.
        if (!styleHasNumbering(val) || isValidHeirarchy(val.styleName, 0)) {
          // to add previous heirarchy levels
          hasMismatchHeirarchy(
            state,
            tr,
            node,
            startPos,
            endPos,
            val.styleName
          );
          tr = applyStyle(val, val.styleName, state, tr) as Transaction;
          dispatch(tr);
        }
      });
    }
  }

  resetNumber(
    state: EditorState,
    dispatch?: (tr: Transform | Transaction) => void,
    startPos?: number,
    newattrs?
  ) {
    let tr = state.tr;
    if (newattrs) {
      newattrs['reset'] = 'true';
      tr = tr.setNodeMarkup(startPos, undefined, newattrs);
    }
    if (dispatch) {
      dispatch(tr);
    }
  }

  // [FS] IRAD-1231 2021-03-02
  // update the document with the edited styles list.
  getCustomStyles(styleName: string, editorView: EditorView) {
    getStylesAsync().then((result) => {
      if (styleName) {
        const { dispatch, state } = editorView;
        let tr;
        result.forEach((obj) => {
          if (styleName === obj.styleName) {
            tr = updateDocument(state, state.tr, styleName, obj);
          }
        });
        if (tr) {
          dispatch(tr);
        }
      }
    });
  }

  // creates a sample style object
  createCustomObject(editorView: EditorView, mode: number) {
    return {
      styleName: this._styleNameToCreate,
      mode: mode, //0 = new , 1- modify, 2- rename, 3- editall
      styles: {},
      // runtime: runtime,
      editorView: editorView,
    };
  }
}

export const compareAttributes = (mark, style): boolean => {
  if (mark.attrs[ATTR_OVERRIDDEN] !== undefined && mark.attrs[ATTR_OVERRIDDEN])
    return false;

  switch (mark.type.name) {
    case MARKSTRONG:
      return style[STRONG] !== undefined;
    case MARKEM:
      return style[EM] !== undefined;
    case MARKTEXTCOLOR:
      return mark.attrs['color'] === style[COLOR];
    case MARKFONTSIZE:
      return mark.attrs['pt'] == Number(style[FONTSIZE]);
    case MARKFONTTYPE:
      return mark.attrs['name'] === style[FONTNAME];
    // FIX: strike through formatting not being respected on re-entry into doc editor mode.
    case MARKSTRIKE:
    case MARKSUPER:
    case MARKSUB:
      return false;
    case MARKTEXTHIGHLIGHT:
      return mark.attrs['highlightColor'] === style['textHighlight'];
    case MARKUNDERLINE:
      return style[UNDERLINE] !== undefined;
    default:
      return false;
  }
};

export function compareMarkWithStyle(
  mark,
  style,
  tr,
  startPos,
  _endPos,
  retObj
) {
  if (!style) return tr;
  const overridden = !compareAttributes(mark, style);

  if (
    undefined !== mark.attrs[ATTR_OVERRIDDEN] &&
    mark.attrs[ATTR_OVERRIDDEN] !== overridden &&
    tr.curSelection
  ) {
    mark.attrs[ATTR_OVERRIDDEN] = overridden;
    retObj.modified = true;
  }

  return tr;
}

export function getMarkByStyleName(styleName: string, schema: Schema) {
  const styleProp = getCustomStyleByName(styleName);
  const marks = [];
  let markType = null;
  let attrs = null;
  if (styleProp?.styles) {
    for (const property in styleProp.styles) {
      switch (property) {
        case STRONG:
        case BOLDPARTIAL:
          if (styleProp.styles[property]) {
            markType = schema.marks[MARKSTRONG];
            marks.push(markType.create(attrs));
          }
          break;

        case EM:
          markType = schema.marks[MARKEM];
          if (styleProp.styles[property]) marks.push(markType.create(attrs));
          break;

        case COLOR:
          markType = schema.marks[MARKTEXTCOLOR];
          attrs = styleProp.styles[property]
            ? { color: styleProp.styles[property] }
            : null;
          marks.push(markType.create(attrs));
          break;

        case FONTSIZE:
          markType = schema.marks[MARKFONTSIZE];
          attrs = styleProp.styles[property]
            ? { pt: styleProp.styles[property] }
            : null;
          marks.push(markType?.create(attrs));
          break;

        case FONTNAME:
          markType = schema.marks[MARKFONTTYPE];
          attrs = styleProp.styles[property]
            ? { name: styleProp.styles[property] }
            : null;
          marks.push(markType?.create(attrs));
          break;

        case TEXTHL:
          markType = schema.marks[MARKTEXTHIGHLIGHT];
          attrs = styleProp.styles[property]
            ? { highlightColor: styleProp.styles[property] }
            : null;
          marks.push(markType.create(attrs));
          break;

        case UNDERLINE:
          markType = schema.marks[MARKUNDERLINE];
          marks.push(markType.create(attrs));
          break;

        default:
          break;
      }
    }
  }
  return marks;
}

function getUpdatedAttrs(
  node: Node,
  styleProp: Style,
  styleName: string
): Record<string, unknown> {
  const newattrs = { ...node.attrs };

  if (!node?.attrs?.overriddenIndent) {
    newattrs.indent = null;
  }
  newattrs.styleName = styleName;
  if (styleProp.styles.indentPosition) {
    newattrs.indentPosition = styleProp.styles.indentPosition;
    newattrs.hangingIndent = true;
  }

  return newattrs;
}

function applyCommandAttrs(
  element: UICommand,
  node: Node,
  styleProp: Style,
  newattrs: Record<string, unknown>
): Record<string, unknown> {
  if (!styleProp?.styles) return newattrs;

  if (element instanceof TextAlignCommand) {
    newattrs.align = node?.attrs?.overriddenAlign
      ? node.attrs.overriddenAlignValue
      : styleProp.styles.align;
  } else if (element instanceof TextLineSpacingCommand) {
    newattrs.lineSpacing = node?.attrs?.overriddenLineSpacing
      ? node.attrs.overriddenLineSpacingValue
      : getLineSpacingValue(styleProp.styles.lineHeight || '');
  } else if (element instanceof ParagraphSpacingCommand) {
    newattrs.paragraphSpacingAfter = styleProp.styles.paragraphSpacingAfter || null;
    newattrs.paragraphSpacingBefore = styleProp.styles.paragraphSpacingBefore || null;
  } else if (element instanceof IndentCommand) {
    if (node?.attrs?.overriddenIndent) {
      newattrs.indent = paragraphIndentValue(node.attrs.indent, node.attrs.overriddenIndentValue);
    } else if (styleProp.styles.isLevelbased) {
      newattrs.indent = paragraphIndentValue(node.attrs.indent, styleProp.styles.styleLevel);
    } else {
      newattrs.indent = paragraphIndentValue(node.attrs.indent, styleProp.styles.indent);
    }
  }
  return newattrs;
}

export function applyStyleForTableColumnCell(
  styleProp: Style,
  styleName: string,
  state: EditorState,
  tr: Transform,
  node: Node,
  startPos: number,
  opt?: number
) {
  const loading = !styleProp;
  tr = removeAllMarksExceptLinkForTableColumnCell(startPos, node, tr);

  if (loading || !opt) {
    styleProp = getCustomStyleByName(styleName);
  }

  if (!styleProp?.styles) return tr;
  const _commands = getCachedStyleCommands(styleName, styleProp.styles);
  let newattrs = getUpdatedAttrs(node, styleProp, styleName);

  _commands.forEach((element) => {
    newattrs = applyCommandAttrs(element, node, styleProp, newattrs);
    if (
      element.executeCustom &&
      typeof element.executeCustom === 'function'
    ) {
      const returnVal = element.executeCustomStyleForTable(state, tr, startPos, startPos + node.nodeSize);
      if (typeof returnVal != 'boolean') {
        tr = returnVal;
      }
    }
  });
  const originalSelectionPos = state.selection?.from;
  const storedmarks = getCachedMarksByStyleName(styleName, state.schema);
  newattrs.id = null === newattrs.id ? '' : null;
  if (isAllowedNode(node)) {
    tr = tr.setNodeMarkup(startPos, undefined, newattrs);
  }
  (tr as Transaction).storedMarks = storedmarks;
  if (state.selection && !state.selection.empty) {
    const newFrom = tr.mapping.map(state.selection.from);
    const newTo = tr.mapping.map(state.selection.to);
    (tr as Transaction).setSelection(TextSelection.create(tr.doc, newFrom, newTo));
  } else if (originalSelectionPos) {
    (tr as Transaction).setSelection(TextSelection.create(tr.doc, originalSelectionPos));
  }

  return tr;
}

// Shallow property-by-property equality for two attr objects.
function shallowAttrsEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

// Check if a paragraph node's text children already have exactly the expected
// marks (plus any preserved link/override/spacer marks). If so, the
// remove-all-marks + re-add cycle can be skipped entirely.
function nodeAlreadyStyled(node: Node, expectedMarks: Mark[]): boolean {
  let hasTextChildren = false;
  let allCorrect = true;
  node.forEach((child) => {
    if (!child.isText || !allCorrect) return;
    hasTextChildren = true;
    const relevant = (child.marks || []).filter(
      (m) =>
        m.type.name !== 'link' &&
        m.type.name !== 'override' &&
        m.type.name !== 'spacer'
    );
    if (relevant.length !== expectedMarks.length) {
      allCorrect = false;
      return;
    }
    for (const em of expectedMarks) {
      if (!relevant.some((rm) => rm.eq(em))) {
        allCorrect = false;
        return;
      }
    }
  });
  // No text children → marks are trivially correct (nothing to add/remove)
  return !hasTextChildren || allCorrect;
}

export function normalizedIndentValue(value: unknown): unknown {
  if (value == null || value === '') return value;
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? numericValue : value;
}

function paragraphIndentValue(current: unknown, desired: unknown): unknown {
  const target = normalizedIndentValue(desired);
  // A legacy string level must not become a tracked change just by reapplying its style.
  return typeof current === 'string' && normalizedIndentValue(current) === target
    ? current
    : target;
}

function restoreSelectionAfterStyle(state: EditorState, tr: Transform) {
  const originalSelectionPos = state.selection?.from;
  try {
    if (state.selection && !state.selection.empty) {
      const newFrom = tr.mapping.map(state.selection.from);
      const newTo = tr.mapping.map(state.selection.to);
      if (newFrom <= tr.doc.content.size && newTo <= tr.doc.content.size) {
        (tr as Transaction).setSelection(TextSelection.create(tr.doc, newFrom, newTo));
      }
    } else if (
      typeof originalSelectionPos === 'number' &&
      originalSelectionPos <= tr.doc.content.size
    ) {
      (tr as Transaction).setSelection(TextSelection.create(tr.doc, originalSelectionPos));
    }
  } catch {
    return;
  }
}

function applyStyleEx(
  styleProp: Style,
  styleName: string,
  state: EditorState,
  tr: Transform,
  node: Node,
  startPos: number,
  endPos: number,
  way: number,
  opt?: number
) {
  const loading = !styleProp;
  // Custom style is applied from menu the endpos is correct ie nodesize is calculating correct
  // when loading the document with a node having custom style the nodesize is one point less
  // to fix that added +1 to endpos
  const lastChild = tr.doc.nodeAt(endPos);
  endPos = null === lastChild ? endPos : endPos + 1;

  // Resolve styleProp early so we can detect no-ops before removing marks.
  if (loading || !opt) {
    styleProp = getCustomStyleByName(styleName);
  }

  if (styleProp?.styles) {
    const _commands = getCachedStyleCommands(styleName, styleProp.styles);
    const indentCommands = _commands.filter((element) => element instanceof IndentCommand);
    const formattingCommands = _commands.filter((element) => !(element instanceof IndentCommand));
    const newattrs = { ...node.attrs };

    // Indent overriding not working on a paragraph where custom style is applied
    if (!node?.attrs?.overriddenIndent) {
      newattrs.indent = null;
    }

    newattrs.styleName = styleName;
    if (styleProp.styles.indentPosition) {
      newattrs.indentPosition = styleProp.styles.indentPosition;
      newattrs.hangingIndent = true;
    }

    // Phase 1: compute newattrs from style commands (attrs only, no marks yet)
    if (!newattrs.hangingIndent) {
      tr = removeHangingIndentMark(startPos, endPos, tr);
    }
    _commands.forEach((element) => {
      if (styleProp?.styles) {
        // to set the node attribute for text-align
        if (element instanceof TextAlignCommand) {
          // if user override the align style then retian that align style
          // using the overridenAlign property we can find align style overrided or not
          if (String(node?.attrs?.overriddenAlign) === 'true') {
            newattrs.align = node.attrs.overriddenAlignValue;
          } else {
            newattrs.align = styleProp.styles.align;
          }
          // to set the node attribute for line-height
        } else if (element instanceof TextLineSpacingCommand) {
          // Issue fix : Linespacing Double and Single not applied in the sample text paragraph
          // if user override the lineSpacing style then retian that lineSpacing style
          // using the overriddenLineSpacing property we can find lineSpacing style overrided or not
          if (String(node?.attrs?.overriddenLineSpacing) === 'true') {
            newattrs.lineSpacing = node?.attrs?.overriddenLineSpacingValue;
          } else {
            newattrs.lineSpacing = getLineSpacingValue(
              styleProp.styles.lineHeight || ''
            );
          }
        } else if (element instanceof ParagraphSpacingCommand) {
          // Add in leading and trailing spacing (before and after a paragraph)
          newattrs.paragraphSpacingAfter =
            styleProp.styles.paragraphSpacingAfter || null;
          newattrs.paragraphSpacingBefore =
            styleProp.styles.paragraphSpacingBefore || null;
        } else if (element instanceof IndentCommand) {
          // [FS] IRAD-1162 2021-1-25
          // Bug fix: indent not working along with level
          // if user override the indent style then retian that indent style
          // using the overriddenIndent property we can find indent style overrided or not

          if (String(node?.attrs?.overriddenIndent) === 'true') {
            newattrs.indent = paragraphIndentValue(node.attrs.indent, node.attrs.overriddenIndentValue);
          } else {
            newattrs.indent = paragraphIndentValue(node.attrs.indent, styleProp.styles.isLevelbased
              ? styleProp.styles.styleLevel
              : styleProp.styles.indent);
          }
        }
      }
    });

    // No-op check: if attrs are unchanged and marks already match, skip the
    // entire remove-all-marks + re-add cycle. This is the biggest win on
    // initial document load where nodes are already correctly styled.
    const expectedMarks = getCachedMarksByStyleName(styleName, state.schema);
    const formattingUpToDate = shallowAttrsEqual(node.attrs, newattrs) && nodeAlreadyStyled(node, expectedMarks);
    if (!formattingUpToDate) {
      // Phase 2: remove existing marks and re-add style marks
      // Issue fix: applied link is missing after applying a custom style.
      tr = removeAllMarksExceptLink(startPos, endPos, tr);

      formattingCommands.forEach((element) => {
        // to set the marks for the node
        if (
          element.executeCustom &&
          typeof element.executeCustom === 'function'
        ) {
          const returnVal = element.executeCustom(state, tr, startPos, endPos);
          if (typeof returnVal != 'boolean') {
            tr = returnVal;
          }
        }
      });
      const storedmarks = expectedMarks;
      newattrs.id = null === newattrs.id ? '' : null;

      tr = _setNodeAttribute(state, tr, startPos, endPos, newattrs);
      (tr as Transaction).storedMarks = storedmarks;
    }

    // apply bold first word/sentence custom style
    if (way === 1) {
      tr = applyLineStyle(state, tr, node, startPos);
    }

    indentCommands.forEach((element) => {
      const returnVal = element.executeCustom(state, tr, startPos, endPos);
      if (typeof returnVal != 'boolean') {
        tr = returnVal;
      }
    });
    restoreSelectionAfterStyle(state, tr);
  } else {
    // No style — just remove marks (original behavior for clearing styles)
    tr = removeAllMarksExceptLink(startPos, endPos, tr);
  }
  return tr;
}

// [FS] IRAD-1238 2021-03-08
// Fix: Shows alert message 'This Numberings breaks hierarchy, Previous levels are missing' on create styles
// if a numbering applied in editor.
function styleHasNumbering(style) {
  let hasNumbering = false;
  hasNumbering = style.styles.hasNumbering ? style.styles.hasNumbering : false;
  return hasNumbering;
}

// [FS] IRAD-1238 2021-03-08
// Check for the style with previous numbering level exists
function isValidHeirarchy(
  styleName /* New style to be applied */,
  level: number
) {
  const styleLevel = level > 0 ? level : getStyleLevel(styleName);
  // to find if the previous level of this level present
  const previousLevel = styleLevel - 1;
  return isPreviousLevelExists(previousLevel);
}

// [FS] IRAD-1213 2020-02-23
// Loop the whole document
// if any heirachy misses return true and keep the object in a global object
function hasMismatchHeirarchy(
  _state: EditorState,
  tr: Transform,
  node /* The current node */,
  startPos: number,
  endPos: number,
  styleName? /* New style to be applied */
) {
  const styleLevel = Number(getStyleLevel(styleName || ''));
  const currentLevel = getStyleLevel(node.attrs?.styleName);
  nodesBeforeSelection.splice(0);
  nodesAfterSelection.splice(0);
  const attrs = { ...node.attrs };
  attrs['styleName'] = styleName;
  let previousLevel = null;
  let levelDiff = 0;
  let isAfter = false;

  let hasHeirarchyBroken = false;

  // Manage heirachy for nodes of previous  position
  // if (startPos !== 0) {
  // Fix: document Load Error- Instead of state doc here give transaction doc,because when we apply changes
  // dynamically through transactions the node position  get affected,
  // so depending on state doc nodes' positions is incorrect.
  tr.doc.descendants((node, pos) => {
    if (isAllowedNode(node)) {
      const nodeStyleLevel = getStyleLevel(node.attrs.styleName);
      if (nodeStyleLevel) {
        if (pos < startPos) {
          nodesBeforeSelection.push({ pos, node });
        } else if (pos >= endPos) {
          nodesAfterSelection.push({ pos, node });
        }
      }
    }
    return true;
  });
  if (nodesBeforeSelection.length === 0 && nodesAfterSelection.length === 0) {
    setNewElementObject(attrs, startPos, 0, false);
    hasHeirarchyBroken = true;
  }

  nodesBeforeSelection.forEach((item) => {
    previousLevel = Number(getStyleLevel(item.node.attrs.styleName));
  });
  if (null === previousLevel && null == currentLevel) {
    // No levels established before.
    if (styleLevel !== 1) {
      setNewElementObject(attrs, startPos, null, false);
      hasHeirarchyBroken = true;
    }
  } else {
    //	If this is the first level, identify the level difference with previous level.
    levelDiff = previousLevel ? styleLevel - previousLevel : styleLevel;

    if (0 > levelDiff) {
      // If NOT applying (same level OR adjacent level)

      if (nodesAfterSelection.length === 0) {
        isAfter = true;
        previousLevel = Number(
          getStyleLevel(
            nodesBeforeSelection[nodesBeforeSelection.length - 1].node.attrs
              .styleName
          )
        );
      }
      setNewElementObject(attrs, startPos, previousLevel, isAfter);
      hasHeirarchyBroken = true;
    }
    if (levelDiff > 0) {
      if (selectedNodes.length !== 1) {
        previousLevel = Number(
          getStyleLevel(selectedNodes[0].node.attrs.styleName)
        );
      }
      setNewElementObject(attrs, startPos, previousLevel, false);
    }
  }

  if (0 < nodesAfterSelection.length) {
    const selectedLevel = styleLevel;
    let currentLevel = 0;
    let found = false;
    nodesAfterSelection.every((item) => {
      if (!found) {
        currentLevel = Number(getStyleLevel(item.node.attrs.styleName));
        levelDiff = selectedLevel - currentLevel;

        if (styleLevel > 1 && levelDiff >= 0) {
          if (
            nodesBeforeSelection.length > 0 &&
            nodesBeforeSelection[nodesBeforeSelection.length - 1].node.attrs
              .styleName !== RESERVED_STYLE_NONE
          ) {
            // do nothing
          } else {
            setNewElementObject(attrs, item.pos, 0, false);
            found = true;
            hasHeirarchyBroken = false;
          }

          // do nothing
        } else if (0 === styleLevel) {
          setNewElementObject(attrs, endPos, previousLevel, true);
          hasHeirarchyBroken = false;
        } else {
          if (levelDiff < 0) {
            setNewElementObject(attrs, endPos, selectedLevel, true);
            found = true;
          }
          hasHeirarchyBroken = true;
        }
      }
    });
  }
  return hasHeirarchyBroken;
}

// [FS] IRAD-1387 2021-05-25
// Indent/deindent without heirachy break
export function allowCustomLevelIndent(
  tr: Transform,
  startPos: number,
  styleName: string,
  delta: number
) {
  const styleLevel = Number(getStyleLevel(styleName));
  let allowIndent = false;
  startPos = startPos < 2 ? 2 : startPos - 1;
  if (delta > 0) {
    for (let index = startPos; index >= 0; index--) {
      const element = tr.doc.resolve(index);
      if (element?.parent) {
        const node = element.parent;
        if (isAllowedNode(node)) {
          if (RESERVED_STYLE_NONE !== node.attrs.styleName) {
            const nodeStyleLevel = Number(getStyleLevel(node.attrs.styleName));
            if (
              nodeStyleLevel >= styleLevel ||
              styleLevel - nodeStyleLevel === 1
            ) {
              allowIndent = true;
              break;
            } else {
              index = index - node.nodeSize || 0; //NOSONAR Need to assign the index for the logic
            }
          }
        } else {
          index = index - node.nodeSize || 0; //NOSONAR Need to assign the index for the logic
        }
      }
    }
  } else {
    startPos = startPos + 1;
    for (let index = startPos; index < tr.doc.nodeSize - 2; index++) {
      const element = tr.doc.resolve(index);
      if (element?.parent) {
        const node = element.parent;
        if (isAllowedNode(node)) {
          if (RESERVED_STYLE_NONE !== node.attrs.styleName) {
            const nodeStyleLevel = Number(getStyleLevel(node.attrs.styleName));
            if (nodeStyleLevel >= styleLevel) {
              allowIndent = true;
              index = index - node.nodeSize; //NOSONAR Need to assign the index for the logic
              break;
            } else {
              index = index + node.nodeSize; //NOSONAR Need to assign the index for the logic
            }
          }
        } else {
          index = index + node.nodeSize; //NOSONAR Need to assign the index for the logic
        }
      }
    }
  }

  return allowIndent;
}

// Mange heirarchy for the elements after selection
export function manageElementsAfterSelection(nodeArray, state, tr) {
  let selectedLevel = Number(MISSED_HEIRACHY_ELEMENT.previousLevel);
  let subsequantLevel = 0;
  let counter = 0;

  for (let index = 0; index < nodeArray.length; index++) {
    const item = nodeArray[index];
    subsequantLevel = Number(getStyleLevel(item.node.attrs.styleName));
    if (subsequantLevel !== 0 && selectedLevel !== subsequantLevel) {
      if (subsequantLevel - selectedLevel > 1) {
        subsequantLevel = subsequantLevel - 1;
        const style = getCustomStyleByLevel(subsequantLevel);
        if (style) {
          const newattrs = { ...item.node.attrs };
          newattrs.styleName = style.styleName;
          tr = tr.setNodeMarkup(item.pos, undefined, newattrs);
          selectedLevel = subsequantLevel;
        }
        counter++;
      } else {
        index = nodeArray.length + 1;
      }
    } else if (
      subsequantLevel !== 0 &&
      counter === 0 &&
      nodeArray.length === 0
    ) {
      const style = getCustomStyleByLevel(1);
      if (style) {
        const newattrs = { ...item.node.attrs };
        newattrs.styleName = style.styleName;
        tr = addElement(newattrs, state, tr, item.pos, false, 2, 0);
      }
    }
  }
  return tr;
}
// check the styles with specified levels are defined
function checkLevlsAvailable() {
  let isAvailable = true;
  if (MISSED_HEIRACHY_ELEMENT.attrs) {
    for (
      let index = 1;
      index < MISSED_HEIRACHY_ELEMENT.attrs.styleLevel;
      index++
    ) {
      const styleLevel = getCustomStyleByLevel(index);
      if (!styleLevel) {
        isAvailable = false;
        break;
      }
    }
  }
  return isAvailable;
}
// keep the position and node details in a global variable
function setNewElementObject(attrs, startPos, previousLevel, isAfter) {
  MISSED_HEIRACHY_ELEMENT.isAfter = isAfter;
  MISSED_HEIRACHY_ELEMENT.attrs = attrs;
  MISSED_HEIRACHY_ELEMENT.startPos = startPos;
  MISSED_HEIRACHY_ELEMENT.previousLevel = previousLevel;
}

export function insertParagraph(nodeAttrs, startPos, tr, index, state?) {
  if (state?.schema && nodeAttrs) {
    const paragraph = state.schema.nodes[PARAGRAPH];
    // [FS] IRAD-1202 2021-02-15
    // Handle Numbering case for None styles.
    // Use the styleName to hold the style level.
    const customStyle = getCustomStyleByLevel(index);
    nodeAttrs = resetNodeAttrs(nodeAttrs, customStyle);
    const paragraphNode = paragraph.create(nodeAttrs, null, null);
    tr = tr.insert(startPos, Fragment.from(paragraphNode));
  }
  return tr;
}

// [FS] IRAD-1243 2021-05-05
// To reset the previous numbering custom style attribute values.
export function resetNodeAttrs(nodeAttrs, customStyle) {
  nodeAttrs.styleName = customStyle ? customStyle.styleName : '';
  nodeAttrs.indent = null;
  nodeAttrs.lineSpacing = null;
  nodeAttrs.paddingBottom = null;
  nodeAttrs.paddingTop = null;
  return nodeAttrs;
}

export function addElementEx(
  nodeAttrs,
  state,
  tr,
  startPos,
  after,
  previousLevel,
  currentLevel?
) {
  let level = 0;
  let counter = 0;
  const nextLevel = 0;
  if (after) {
    //SL-2
    addElementAfter(nodeAttrs, state, tr, startPos, nextLevel);
  } else {
    level = previousLevel ? previousLevel - 1 : 0;
    counter = currentLevel ?? 0;
  }

  for (let index = level; index > counter; index--) {
    tr = insertParagraph(nodeAttrs, startPos, tr, index, state);
  }
  return { tr, level, counter };
}

function addElement(
  nodeAttrs,
  state,
  tr,
  startPos,
  isAfter,
  appliedLevel,
  currentLevel
) {
  return addElementEx(
    nodeAttrs,
    state,
    tr,
    startPos,
    isAfter,
    appliedLevel,
    currentLevel
  ).tr;
}

export function addElementAfter(nodeAttrs, state, tr, startPos, nextLevel) {
  const element = addElementEx(nodeAttrs, state, tr, startPos, true, nextLevel);
  if (element) {
    tr = element.tr;
    const { counter, level } = element;
    if (level === counter) {
      tr = insertParagraph(nodeAttrs, startPos, tr, 1);
    }
  }
  return tr;
}

export function getStyleLevel(styleName: string) {
  let styleLevel = 0;
  if (undefined !== styleName && styleName) {
    const styleProp = getCustomStyleByName(styleName);
    if (
      styleProp?.styles?.styleLevel
      // FIX: show warning if we delete a custom style with bullet list which is already applied in doucment.
      // &&styleProp?.styles?.hasNumbering
    ) {
      styleLevel = styleProp.styles.styleLevel;
    } else if (styleName.includes(RESERVED_STYLE_NONE_NUMBERING)) {
      const indices = styleName.split(RESERVED_STYLE_NONE_NUMBERING);
      if (indices && 2 === indices.length) {
        styleLevel = parseInt(indices[1]);
      }
    }
  }
  return styleLevel;
}

// Need to change this function code duplicates with applyStyle()
// Re-resolve a node's current position in the transaction's document.
// Indentation commands restructure lists, which invalidates positions captured
// before earlier nodes were processed. Untouched nodes keep object identity
// across steps, so identity comparison recovers the correct position even when
// the transaction mapping is imprecise across list reconstruction.
export function findCurrentNodePosition(
  tr: Transform,
  node: Node,
  pos: number
): number | null {
  const docSize = tr.doc.content.size;
  if (pos >= 0 && pos <= docSize && tr.doc.nodeAt(pos) === node) {
    return pos;
  }
  const mappedPos = tr.mapping.map(pos, 1);
  if (
    mappedPos >= 0 &&
    mappedPos <= docSize &&
    tr.doc.nodeAt(mappedPos) === node
  ) {
    return mappedPos;
  }
  let foundPos: number | null = null;
  tr.doc.descendants((candidate, candidatePos) => {
    if (candidate === node) {
      foundPos = candidatePos;
      return false;
    }
    return true;
  });
  return foundPos;
}

// Apply an operation to previously collected candidates in reverse document
// order, re-resolving each node's position immediately before use. Reverse
// order means restructuring of already-processed (later) content cannot shift
// the positions of content still to be processed, and re-resolution covers
// the remaining cases (such as nesting) where positions can still move.
export function applyToNodesReversed(
  tr: Transform,
  candidates: Array<{ node: Node; pos: number }>,
  apply: (tr: Transform, node: Node, pos: number) => Transform
): Transform {
  const ordered = [...candidates].sort((a, b) => b.pos - a.pos);
  for (const candidate of ordered) {
    const currentPos = findCurrentNodePosition(tr, candidate.node, candidate.pos);
    if (currentPos === null) {
      continue;
    }
    const currentNode = tr.doc.nodeAt(currentPos);
    if (!currentNode) {
      continue;
    }
    tr = apply(tr, currentNode, currentPos);
  }
  return tr;
}

export function applyLatestStyle(
  styleName: string,
  state: EditorState,
  tr: Transform,
  node: Node,
  startPos: number,
  endPos: number,
  style?: Style,
  opt?: number
) {
  const way = 1;
  tr = applyStyleEx(
    style,
    styleName,
    state,
    tr,
    node,
    startPos,
    endPos,
    way,
    opt
  );
  return tr;
}

function isAllowedNode(node) {
  return node.type.name === 'paragraph' || node.type.name === 'enhanced_table_figure_notes';
}

// [FS] IRAD-1088 2020-10-05
// set custom style for node
function _setNodeAttribute(
  _state: EditorState,
  tr: Transform,
  from: number,
  to: number,
  attribute
) {
  // Fast path: if the range covers a single allowed node, skip the
  // nodesBetween traversal and call setNodeMarkup directly.
  if (typeof tr.doc.nodeAt === 'function') {
    const node = tr.doc.nodeAt(from);
    if (node && isAllowedNode(node) && from + node.nodeSize >= to) {
      return tr.setNodeMarkup(from, undefined, attribute);
    }
  }
  tr.doc.nodesBetween(from, to, (node, startPos) => {
    if (isAllowedNode(node)) {
      tr = tr.setNodeMarkup(startPos, undefined, attribute);
    }
  });
  return tr;
}

export function removeAllMarksExceptLinkForTableColumnCell(
  pos: number,
  node: Node,
  tr: Transform
) {

  if (node?.type.name !== 'paragraph') {
    return tr;
  }
  // Batch mark removal: collect unique mark types, then issue one removeMark
  // per type over the full paragraph range (instead of per-text-node-per-mark).
  const from = pos + 1;
  const to = pos + node.nodeSize - 1;
  const markTypesToRemove = new Set<MarkType>();
  node.forEach((child) => {
    if (child.isText && child.marks?.length > 0) {
      child.marks.forEach((mark) => {
        if (
          !mark.attrs[ATTR_OVERRIDDEN] &&
          'link' !== mark.type.name &&
          'override' !== mark.type.name
        ) {
          markTypesToRemove.add(mark.type);
        }
      });
    }
  });
  markTypesToRemove.forEach((markType) => {
    tr = tr.removeMark(from, to, markType);
  });
  return tr;
}

function removeHangingIndentMark(startPos: number,
  endPos: number,
  tr: Transform) {
  tr?.doc.nodesBetween(startPos, endPos, (node, pos) => {
    if (node.marks?.length > 0) {
      for (const mark of node.marks) {
        if (mark.type.name === 'mark-hanging-indent' || mark.type.name === 'mark-spacer') {
          tr.removeMark(pos, pos + node.nodeSize, mark.type);
        }
      }
    }
    return true;
  });
  return tr;
}

// [FS] IRAD-1087 2020-11-02
// Issue fix: Missing the applied link after applying a style
export function removeAllMarksExceptLink(
  from: number,
  to: number,
  tr: Transform
) {
  // Batch mark removal: collect unique mark types, then issue one removeMark
  // per type over the full range (instead of per-text-node-per-mark).
  const markTypesToRemove = new Set<MarkType>();
  tr?.doc.nodesBetween(from, to, (node) => {
    if (node.marks?.length > 0) {
      node.marks.forEach((mark) => {
        if (
          'link' !== mark.type.name &&
          'override' !== mark.type.name &&
          'spacer' !== mark.type.name &&
          !mark.attrs[ATTR_OVERRIDDEN]
        ) {
          markTypesToRemove.add(mark.type);
        }
      });
    }
    return true;
  });
  markTypesToRemove.forEach((markType) => {
    tr = tr.removeMark(from, to, markType);
  });
  return tr;
}

export function handleRemoveMarks(tr: Transform, tasks) {
  tasks.forEach((job) => {
    const { mark } = job;
    if (!mark.attrs[ATTR_OVERRIDDEN]) {
      const to = job.pos + job.node?.nodeSize;
      tr = tr.removeMark(job.pos, to, mark.type);
    }
  });
  return tr;
}

// [FS] IRAD-1087 2020-10-14
// Apply selected styles to document
export function applyStyle(
  style: Style,
  styleName: string,
  state: EditorState,
  tr: Transform
) {
  const { selection } = state;
  let startPos, endPos;
  let positions = [];
  if (selection instanceof CellSelection) {
    if (isColumnCellSelected(selection)) {
      positions = getSelectedCellPositions(selection);
    }
    else {
      // When selecting multiple cells
      const $anchor = selection.$anchorCell;
      const $head = selection.$headCell;

      const firstCell = $anchor.pos < $head.pos ? $anchor : $head;
      const lastCell = $anchor.pos < $head.pos ? $head : $anchor;
      startPos = firstCell.pos;
      endPos = lastCell.pos + lastCell.nodeAfter.nodeSize;
    }

  } else {
    startPos = selection.$from.before(
      selection.$from.depth === 0 ? 1 : selection.$from.depth
    );
    endPos = selection.$to?.end();
  }


  return applyStyleToEachNode(state, startPos, endPos, tr, style, styleName, positions);
}

// apply style to each selected node (when style applied to multiple paragraphs)
export function applyStyleToEachNode(
  state: EditorState,
  from: number,
  to: number,
  tr: Transaction | Transform,
  style: Style,
  styleName: string,
  positions: number[] = []
) {
  const way = 0;
  if (positions.length > 0) {
    const cellCandidates: Array<{ node: Node; pos: number }> = [];
    positions.forEach(pos => {
      const node = tr.doc.nodeAt(pos);
      if (node) {
        cellCandidates.push({ node, pos });
      }
    });
    tr = applyToNodesReversed(tr, cellCandidates, (cellTr, cellNode, cellPos) => {
      const paragraphCandidates: Array<{ node: Node; pos: number }> = [];
      findParagraphsInNode(cellNode, cellPos, (paraNode, paraPos) => {
        if (paraNode.type.name === 'paragraph' || paraNode.type.name === 'enhanced_table_figure_notes') {
          paragraphCandidates.push({ node: paraNode, pos: paraPos });
        }
      });
      return applyToNodesReversed(cellTr, paragraphCandidates, (paraTr, paraNode, paraPos) =>
        applyStyleForTableColumnCell(style, styleName, state, paraTr, paraNode, paraPos)
      );
    });
  }
  else {
    const candidates: Array<{ node: Node; pos: number }> = [];
    tr.doc.nodesBetween(from, to, (node, startPos) => {
      if (node.type.name === 'paragraph') {
        candidates.push({ node, pos: startPos });
      }
    });
    tr = applyToNodesReversed(tr, candidates, (currentTr, node, pos) => {
      // Issue fix: When style applied to multiple paragraphs, some of the paragraph's objectId found in deletedObjectId's
      const end = Math.min(pos + node.content.size, currentTr.doc.content.size);
      return applyStyleEx(style, styleName, state, currentTr, node, pos, end, way);
    });
  }

  tr = applyLineStyle(state, tr, null, 0);
  return tr;
}
// Fix: bold first sentence custom style not showing after reload editor.
export function applyLineStyle(
  state: EditorState,
  tr: Transform,
  node: Node,
  startPos: number
) {
  if (node) {
    if (node.attrs?.styleName) {
      const styleProp = getCustomStyleByName(node.attrs.styleName);
      if (styleProp?.styles?.boldPartial) {
        if (!tr) {
          tr = state.tr;
        }
        tr = addMarksToLine(
          tr,
          state,
          node,
          startPos,
          styleProp.styles.boldSentence
        );
      }
    }
  } else {
    const { selection } = state;
    let from, to;
    if (selection instanceof CellSelection) {
      // When selecting multiple cells
      const $anchor = selection.$anchorCell;
      const $head = selection.$headCell;

      const firstCell = $anchor.pos < $head.pos ? $anchor : $head;
      const lastCell = $anchor.pos < $head.pos ? $head : $anchor;
      from = firstCell.pos;
      to = lastCell.pos + lastCell.nodeAfter.nodeSize;
    } else {
      from = selection?.$from.before(
        selection.$from.depth === 0 ? 1 : selection.$from.depth
      );
      to = selection?.$to?.end();
    }

    // [FS] IRAD-1168 2021-06-21
    // FIX: multi-select paragraphs and apply a style with the bold the first sentence,
    // only the last selected paragraph have bold first sentence.
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (node.content && node.content.size > 0) {
        // Check styleName is available for node
        if (node.attrs?.styleName) {
          const styleProp = getCustomStyleByName(node.attrs.styleName);
          if (styleProp?.styles?.boldPartial) {
            if (!tr) {
              tr = state.tr;
            }
            tr = addMarksToLine(
              tr,
              state,
              node,
              pos,
              styleProp.styles.boldSentence
            );
          }
        }
      }
    });
  }
  return tr;
}
// add bold marks to node
export function addMarksToLine(tr, state, node, pos, boldSentence) {
  const markType = state.schema.marks[MARKSTRONG];
  if (!markType) return tr;

  const textContent = node.textContent;
  if (!textContent) return tr;
  let endIndex = -1;
  if (boldSentence) {
    // Get the index of the first sentence-ending character
    const sentenceEndChars = ['.', '!', '?', '\n'];
    endIndex = Math.min(
      ...sentenceEndChars
        .map((char) => textContent.indexOf(char))
        .filter((index) => index !== -1)
    );
  } else {
    // Get the index of the first space or sentence-ending character
    endIndex = textContent.indexOf(' ');
    if (endIndex === -1) {
      endIndex = textContent.length;
    }
  }

  // No valid sentence or word found
  if (endIndex === -1 || endIndex === Infinity) return tr;
  const firstSentence = textContent.slice(0, endIndex + (boldSentence ? 1 : 0));
  const firstSentenceLen = firstSentence.length;

  // Single-pass replacement for the original two-descendants traversal:
  //   1) remove old bold marks from text children within the first sentence
  //   2) once the child covering the end of the first sentence is reached,
  //      add the new bold mark over the entire first sentence range
  let cumulativeSize = 0;
  let childNodePos = pos;
  let stopTraversal = false;
  node.descendants((child) => {
    if (stopTraversal || !child.isText) {
      return !stopTraversal;
    }

    // Stop if previous children already exceeded the first sentence length.
    if (cumulativeSize > firstSentenceLen) {
      stopTraversal = true;
      return false;
    }

    cumulativeSize += child.nodeSize;
    const mark = child.marks.find((m) => m.type === markType);

    // Remove old bold mark if present and not overridden.
    if (mark && !mark.attrs.overridden) {
      tr = tr.removeMark(
        childNodePos,
        childNodePos + child.nodeSize + 1,
        markType
      );
    }

    childNodePos = pos + cumulativeSize;

    // When we've covered the first sentence, add the new bold mark and stop.
    if (firstSentenceLen <= cumulativeSize) {
      if (!mark) {
        tr = tr.addMark(pos, pos + firstSentenceLen + 1, markType.create());
      } else if (!mark.attrs.overridden) {
        tr = tr.addMark(
          pos,
          pos + firstSentenceLen + 1,
          markType.create({ boldSentence: true })
        );
      }
      // If mark is overridden, skip adding (preserve user override).
      stopTraversal = true;
      return false;
    }

    return true;
  });

  return tr;
}
//to get the selected node
export function getNode(
  _state: EditorState,
  from: number,
  to: number,
  tr: Transform
): Node {
  let selectedNode = null;
  selectedNodes.splice(0);
  tr.doc.nodesBetween(from, to, (node, startPos) => {
    if (node.type.name === 'paragraph' || node.type.name === 'enhanced_table_figure_notes') {
      if (null == selectedNode) {
        selectedNode = node;
      }
      selectedNodes.push({ pos: startPos, node });
    }
  });
  return selectedNode;
}

// [FS] IRAD-1176 2021-02-08
// update the editor doc with the modified style changes.
export function updateDocument(
  state: EditorState,
  tr: Transform,
  styleName: string,
  style: Style
) {
  const candidates: Array<{ node: Node; pos: number }> = [];
  state.doc.descendants(function (child, pos) {
    if (haveEligibleChildren(child, styleName)) {
      candidates.push({ node: child, pos });
    }
  });
  return applyToNodesReversed(tr, candidates, (currentTr, node, pos) =>
    applyLatestStyle(
      node.attrs.styleName,
      state,
      currentTr,
      node,
      pos,
      pos + node.content.size + 1,
      style
    )
  );
}

// [FS] IRAD-1223 2021-03-01
// To check if the custom style have numbering and also used in the document
export function isCustomStyleAlreadyApplied(
  styleName: string,
  editorState: EditorState
) {
  let found = false;
  const { doc } = editorState;
  doc.nodesBetween(0, doc.nodeSize - 2, (node) => {
    if (node.content && node.content.size > 0) {
      const styleLevel = getStyleLevel(styleName);
      if (!found && 0 < styleLevel && node.attrs.styleName === styleName) {
        found = true;
      }
    }
  });
  return found;
}

function haveEligibleChildren(node: Node, styleName: string) {
  return node.type.name === 'paragraph' && styleName === node.attrs.styleName;
}

// [FS] IRAD-1350 2021-05-19
// To check the style have numbering
// blocks edit if the style is already applied in editor
export function isLevelUpdated(
  state: EditorState,
  styleName: string,
  style: Style
) {
  let bOK = false;
  // [FS] IRAD-1478 2021-06-24
  // this custom style (with numbering) already applied in editor
  if (isCustomStyleAlreadyApplied(styleName, state)) {
    // now need to check if user edits the numbering level , if yes then block modify the style
    const currentLevel = getStyleLevel(styleName);
    // [FS] IRAD-1496 2021-06-25
    // Fix: warning message not showing if deselect numbering and save
    if (
      (style?.styles &&
        currentLevel > 0 &&
        undefined !== style.styles.hasNumbering &&
        !style.styles.hasNumbering) ||
      (style?.styles && undefined === style?.styles?.styleLevel) ||
      style?.styles?.styleLevel !== currentLevel
    ) {
      bOK = true;
    }
  }
  return bOK;
}
