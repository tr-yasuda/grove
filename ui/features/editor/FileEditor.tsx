import type { MarkdownEditSource } from "./markdownEditSource.ts";
import type { TableSource } from "./MarkdownTableDialog.tsx";
import { useSelectionHistory } from "./useSelectionHistory.tsx";
import { useMarkdownFormat } from "./useMarkdownFormat.tsx";
import { DelimitedTableAction } from "./DelimitedTable.tsx";
import { MarkdownExport } from "./MarkdownExport.tsx";
import { attachTextMateHighlighting } from "./textMate/highlighting.ts";
import { registerMarkdownLinkCompletion } from "./markdownLinkCompletion.ts";
import { registerReactPropsCompletion } from "./reactPropsCompletion.ts";
import { monitorTypeScriptDiagnostics } from "./typescriptDiagnostics.ts";
import type { NodeRunState } from "../../../src/modules/nodeRun/contract.ts";
import type { Point } from "../../../src/modules/activity/records.ts";
import type { WorktreeLocation } from "../../../src/modules/editor/location.ts";
import type { TextMatch } from "../../../src/modules/workspace/searchText.ts";
import {
  changeEndings,
  originalEndings,
  modelEndings,
  restoreEditorText,
  type LineEndings,
} from "./lineEndings.ts";
import { trackCursor } from "./cursor.ts";
import { matchExcerpt } from "./locationExcerpt.ts";
import { UnchangedFileError } from "./saveBuffer.ts";
import {
  editor,
  KeyCode,
  KeyMod,
  Selection,
  Uri,
  type IPosition,
} from "monaco-editor/editor/editor.api.js";
import {
  lazy,
  Suspense,
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { type Draft, getDraft, putDraft } from "./drafts.ts";
import { monitor } from "./editorTools.ts";
import { useDependencyTypes } from "./DependencyTypes.tsx";
import { useGradleCatalog } from "./GradleCatalog.tsx";
import { useMavenPom } from "./MavenPom.tsx";
import { useFileSymbols } from "./FileSymbols.tsx";
import {
  FileAction,
  FileActionBar,
  FileActionGroup,
  restoreFileActionFocus,
} from "./FileActionBar.tsx";
import { useInspection } from "./Inspection.tsx";
import type { OpenMarkdownLink } from "./LiveMarkdown.tsx";
import { MarkdownEditorLayout } from "./MarkdownEditorLayout.tsx";
import { useMarkdownImageInsertion } from "./useMarkdownImageInsertion.tsx";
import HelmChartReview, { helmReviewTitle } from "../helm/HelmChartReview.tsx";
import {
  AccountTree,
  TableOfContents,
  NumberedList,
  BulletedList,
  TableIcon,
  Bookmark,
  ChevronDown,
  History,
  Pencil,
  Save,
  Search,
  ClipboardPaste,
  SquareStack,
} from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { call } from "../../shared/bridge.ts";
import {
  PastedComparison,
  pastedComparisonTitle,
} from "./PastedComparison.tsx";
import { DraftRecovery } from "./DraftRecovery.tsx";
import { useHttpRequest } from "./HttpRequest.tsx";
import { useLanguageServer } from "./LanguageServer.tsx";
import { useYamlRename } from "./useYamlRename.tsx";
import { registerYamlAliasCompletion } from "./yamlAliasProvider.ts";
import { YamlAnchorAction } from "./YamlAnchorAction.tsx";
import { useOpenApiOperations } from "./OpenApiOperations.tsx";
import { useCdiNavigation } from "./CdiNavigation.tsx";
import { useServletMappings } from "./ServletMappings.tsx";
import { useFaceletsReferences } from "./FaceletsReferences.tsx";
import { useFxmlReferences } from "./FxmlReferences.tsx";
import { useJpaDeclarations } from "./JpaDeclarations.tsx";
import { useThymeleafFragment } from "./ThymeleafFragment.tsx";
import { useJspNavigation } from "./JspNavigation.tsx";
import { useAngularRelatedFiles } from "./AngularRelatedFiles.tsx";
import { useMarkdownUsages } from "./useMarkdownUsages.tsx";
import { useHtmlStyleSelectors } from "./HtmlStyleSelectors.tsx";
import { useCustomMediaNavigation } from "./CustomMediaNavigation.tsx";
import { useHtmlRegistrationSearch } from "./HtmlRegistrationSearch.tsx";
import {
  JavaCodePatternPanel,
  javaCodePatternLabel,
} from "./JavaCodePatternPanel.tsx";
import { useJavaValueFlow } from "./JavaValueFlow.tsx";
import { useJavaHttpDrafts } from "./JavaHttpDrafts.tsx";
import { useKtorHttpDrafts } from "./KtorHttpDrafts.tsx";
import { useSpringPointcutDeclaration } from "./SpringPointcutDeclaration.tsx";
import { useSpringBeanCandidates } from "./SpringBeanCandidates.tsx";
import { useJavaHierarchy } from "./JavaHierarchy.tsx";
import { useSpringKafkaTopics } from "./SpringKafkaTopics.tsx";
import {
  SymbolRenameDialog,
  symbolRenameLabel,
  symbolRenameNames,
  type SymbolRenameWorkspace,
} from "./SymbolRenameDialog.tsx";
import { LombokPreview } from "./LombokPreview.tsx";
import { javaStructureReader } from "./javaStructure.ts";
import { useFileOutline } from "./FileOutline.tsx";
import { FileStructureTree, structureTreeLabel } from "./FileStructureTree.tsx";
import { JavaRunLaunch } from "../javaRun/JavaRunLaunch.tsx";
import { MultiCursorActions } from "./MultiCursorActions.tsx";
import { PnpmPathsPanel, pnpmPathsLabel } from "./PnpmPathsPanel.tsx";
import { JavaExternalization } from "../resourceBundles/JavaExternalization.tsx";
import { JavaBundleReference } from "../resourceBundles/JavaBundleReference.tsx";
import { SpringProperties } from "./SpringProperties.tsx";
import { FileSnippets } from "./FileSnippets.tsx";
import { FileScratchCalculation } from "./FileScratchCalculation.tsx";
import { CodePatternPanel, codePatternLabel } from "./CodePatternPanel.tsx";
import { CopyrightNotice } from "./CopyrightNotice.tsx";
import { copyrightCommentPrefix } from "./copyrightNoticeText.ts";
import { useEditMacros } from "./useEditMacros.tsx";
import { useMarkdownCodeBlock } from "./useMarkdownCodeBlock.tsx";
import { useMarkdownFill } from "./useMarkdownFill.tsx";
import { useMarkdownSnippet } from "./useMarkdownSnippet.tsx";
import { JsonPathPanel } from "./JsonPathPanel.tsx";
import { useJsonSchema } from "./useJsonSchema.tsx";
import {
  KotlinCodePatternPanel,
  kotlinCodePatternLabel,
} from "./KotlinCodePatternPanel.tsx";
import { XPathPanel } from "./XPathPanel.tsx";
import { useGeneratedXPath } from "./useGeneratedXPath.tsx";
import { JoinNestedIf } from "./JoinNestedIf.tsx";
import { GitLineAuthors, gitLineAuthorsTitle } from "./GitLineAuthors.tsx";
import { XmlRefactoring } from "./XmlRefactoring.tsx";
import { SurroundStatements } from "./SurroundStatements.tsx";
import { supportsShfmt, useFileFormatting } from "./FileFormatting.tsx";
import { NodeRunLaunch } from "../nodeRun/NodeRunLaunch.tsx";
import { scriptLaunchTitles } from "../nodeRun/messages.ts";
import {
  FileHistory,
  fileHistoryTitle,
  checkpointConversionMessage,
  checkpointAttributesUnavailable,
  type ApplyCheckpoint,
} from "./FileHistory.tsx";
import {
  EditorFileComparison,
  compareEditorFileTitle,
  type EditorComparisonSource,
} from "./EditorFileComparison.tsx";
import { checkpointTextFormat } from "./checkpointTextFormat.ts";
import {
  editorAction,
  editorError,
  editorFrame,
  editorHost,
} from "./editorStyles.ts";
import { language, options } from "./monaco.ts";
import {
  readStickyLinesPreference,
  registerStickyLineActions,
} from "./stickyLines.ts";
import { registerOccurrenceActions } from "./occurrenceSelection.ts";
import { registerPostfixExpansion } from "./postfixExpansion.ts";
import { trackLineBookmarks } from "./lineBookmarkTracker.ts";
import {
  useEditorLineBookmarks,
  type EditorLineBookmarkActions,
} from "./useEditorLineBookmarks.ts";
import "./fileEditor.css";

const xmlFileActions = [
  { mode: "attributes", terms: "XML 属性を編集 Edit XML attributes" },
  {
    mode: "child",
    terms: "XML の子要素を追加 タグ Add XML child element subtag",
  },
  {
    mode: "wrap",
    terms: "XML 要素を囲む 親 タグ 内容 Wrap XML element contents",
  },
  { mode: "unwrap", terms: "XML タグを外す 内容を残す Unwrap XML tag" },
] as const;

const DRAFT_DEBOUNCE_MS = 180;
const MAX_EDITOR_CURSORS = 10_000;
let nextTypeScriptModel = 0;
const RECENT_EDIT_VERSIONS = 1024;
const MarkdownContents = lazy(() => import("./MarkdownContentsDialog.tsx"));
const MarkdownList = lazy(() => import("./MarkdownListDialog.tsx"));
const listFormatTitle = tr("Markdown のリスト形式", "Markdown list format");
const listTitle = tr("Markdown のリスト番号", "Markdown list numbering");
const contentsTitle = tr("Markdown の目次", "Markdown table of contents");
const markdownActions = [
  {
    kind: "contents",
    title: contentsTitle,
    Icon: TableOfContents,
    terms: "Markdown の目次 Markdown table of contents TOC",
  },
  {
    kind: "listFormat",
    title: listFormatTitle,
    Icon: BulletedList,
    terms:
      "Markdown のリスト形式 箇条書き 番号付きリスト チェックリスト Markdown list format bullet ordered numbered checklist task",
  },
  {
    kind: "list",
    title: listTitle,
    Icon: NumberedList,
    terms: "Markdown のリスト番号 振り直す Markdown list numbering renumber",
  },
] as const;
const MarkdownTable = lazy(() => import("./MarkdownTableDialog.tsx"));
const markdownTableTitle = tr("Markdown の表", "Markdown table");
const NotebookPanel = lazy(() => import("../notebook/NotebookPanel.tsx"));

export type EditorPoint = { line: number; column: number };
export type EditorLocation = {
  line: number;
  column?: number;
  excerpt?: Pick<TextMatch, "before" | "match" | "after"> & { select?: true };
};

type VisibleLocationExcerpt = {
  requestedLocation?: EditorLocation;
  position: IPosition;
  text: NonNullable<EditorLocation["excerpt"]>;
  caption: string;
};

export type OpenEditorLocation = (
  location: WorktreeLocation,
  excerpt: EditorLocation["excerpt"],
  signal: AbortSignal,
  reportFailure?: (message: string) => void,
) => Promise<boolean>;

export type BookmarkSavePreparation = () => Promise<
  (() => Promise<void>) | undefined
>;

export type FileEditorProps = {
  session: string;
  path: string;
  after: string;
  projectFiles?: readonly string[];
  projectRevision?: string;
  historyPoints?: readonly Point[];
  location?: EditorLocation;
  lineBookmarks?: EditorLineBookmarkActions;
  openLocation: OpenEditorLocation;
  openMarkdownLink?: OpenMarkdownLink;
  structureTreeOpen: boolean;
  setStructureTreeOpen: (open: boolean) => void;
  sourceEncoding?: {
    names: readonly [string, string];
    reopenUtf8: () => void;
  };
  encodingChoices?: readonly {
    encoding: string;
    names: readonly [string, string];
    open: () => void;
  }[];
  encodingError?: string;
  focusAfterReopen?: boolean;
  claimOpenFocus?: () => boolean;
  onSave?: (
    text: string,
    position?: EditorPoint,
    prepareBookmarks?: BookmarkSavePreparation,
  ) => Promise<void>;
  renameWorkspace?: SymbolRenameWorkspace;
  focusEditor?: Ref<() => void>;
  viewPosition?: Ref<() => EditorPoint | undefined>;
  onDirty?: (dirty: boolean) => void;
  onJavaRunChange?: () => void;
  onNodeRunChange?: (started?: NodeRunState) => void;
};
export function FileEditor(props: FileEditorProps) {
  const { path, after, onSave, location } = props;
  const lang = language(path);
  const scriptRunner = /\.groovy$/i.test(path)
    ? "groovy"
    : /\.(?:sh|bash)$/i.test(path)
      ? "shell"
      : /\.[cm]?js$/i.test(path)
        ? "node"
        : undefined;
  const builtInStructure = lang === "typescript" || lang === "javascript";
  const isJava = lang === "java";
  const [javaStructureOpen, setJavaStructureOpen] = useState(false);
  const [javaCodePatternOpen, setJavaCodePatternOpen] = useState(false);
  const javaCodePatternId = useId();
  const javaCodePatternTrigger = useRef<HTMLButtonElement>(null);
  const javaCodePatternAvailable =
    lang === "java" && path.toLowerCase().endsWith(".java");
  const closeJavaCodePattern = () => {
    setJavaCodePatternOpen(false);
    restoreFileActionFocus(javaCodePatternTrigger.current);
  };
  const setStructureTreeOpen = isJava
    ? setJavaStructureOpen
    : props.setStructureTreeOpen;
  const javaStructure = useMemo(
    () =>
      isJava
        ? javaStructureReader(path.slice(path.lastIndexOf("/") + 1))
        : undefined,
    [isJava, path],
  );
  const structureTreeId = useId();
  const structureTreeTrigger = useRef<HTMLButtonElement>(null);
  const [history, setHistory] = useState<{
    current: string;
    points: readonly Point[];
    apply?: ApplyCheckpoint;
  }>();
  const [authorView, setAuthorView] = useState<{
    session: string;
    path: string;
    source: string;
    line: number;
  }>();
  const [pastedSource, setPastedSource] = useState<
    EditorComparisonSource & { selection?: string; multiple: boolean }
  >();
  useLayoutEffect(
    () => () => setPastedSource(undefined),
    [props.session, path],
  );
  const [comparisonSource, setComparisonSource] =
    useState<EditorComparisonSource>();
  const [backup, recover] = useState<Draft>();
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const [skipBookmarkWait, setSkipBookmarkWait] = useState(false);
  const [bookmarkListChecked, setBookmarkListChecked] = useState(false);
  const [endings, setEndings] = useState<LineEndings>(() =>
    originalEndings(after),
  );
  const [written, mark] = useState(false);
  const [dirty, setDirty] = useState(false);
  const bufferDirty = useRef(false);
  const pendingTableCell = useRef(false);
  const [helmReviewOpen, setHelmReviewOpen] = useState(false);
  const helmReviewOpener = useRef<HTMLButtonElement>(null);
  const isHelmChart = path.split("/").at(-1) === "Chart.yaml";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [postfixFeedback, setPostfixFeedback] = useState("");
  const [bookmarkError, setBookmarkError] = useState("");
  const [checkingDraft, setCheckingDraft] = useState(!!onSave);
  const [recoveryFailure, setRecoveryFailure] = useState("");
  const [locationExcerpt, showExcerpt] = useState<VisibleLocationExcerpt>();
  const excerptHighlight = useRef<HTMLElement>(null);
  const visibleExcerpt =
    locationExcerpt?.requestedLocation &&
    locationExcerpt.requestedLocation !== location
      ? undefined
      : locationExcerpt;
  const cancelLocationReveal = useRef<(() => void) | undefined>(undefined);
  const [multiCursorOpen, setMultiCursorOpen] = useState(false);
  const [cursorCount, setCursorCount] = useState(1);
  const multiCursorPanel = useId();
  const bookmarkListLoading = props.lineBookmarks?.store.loading;
  if (bookmarkListLoading === false && !bookmarkListChecked)
    setBookmarkListChecked(true);
  const checkingBookmarks =
    bookmarkListLoading &&
    !bookmarkListChecked &&
    !skipBookmarkWait &&
    !restoredDraft &&
    !backup;
  const editable =
    !!onSave && !recoveryFailure && !backup && !checkingBookmarks;
  const [pnpmPathsOpen, setPnpmPathsOpen] = useState(false);
  const [xpathOpen, setXPathOpen] = useState(false);
  const codePatternPanelId = useId();
  const [codePatternOpen, setCodePatternOpen] = useState(false);
  const [jsonPathOpen, setJsonPathOpen] = useState(false);
  const [kotlinCodePatternOpen, setKotlinCodePatternOpen] = useState(false);
  const isKotlinSource = path.endsWith(".kt");
  const [notebookOpen, setNotebookOpen] = useState(false);
  const isNotebook = /\.ipynb$/i.test(path);
  const tableFormat = /\.csv$/i.test(path)
    ? "csv"
    : /\.tsv$/i.test(path)
      ? "tsv"
      : undefined;
  const isJsonFile = /\.json$/i.test(path);
  const isPnpmLockfile = path.split("/").at(-1) === "pnpm-lock.yaml";
  const retryRecovery = useRef<() => void>(() => {});
  const draftSummary = useRef<HTMLElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const draftStatus = useRef<HTMLSpanElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  function reportPendingTableInput(pending: boolean) {
    pendingTableCell.current = pending;
    latest.current.onDirty?.(bufferDirty.current || pending);
  }
  const savedText = useRef(after);
  const save = useRef<() => void>(() => {});
  const applyCheckpoint = useRef<
    | ((
        revision: string,
        text: string,
        version: number,
        signal: AbortSignal,
      ) => Promise<void>)
    | undefined
  >(undefined);
  const editing = useRef<editor.IStandaloneCodeEditor | null>(null);
  useLayoutEffect(() => () => setAuthorView(undefined), [props.session, path]);
  const editMacros = useEditMacros(editing, editable && !checkingDraft);
  const trackedBookmarks = useRef<
    ReturnType<typeof trackLineBookmarks> | undefined
  >(undefined);
  function closeCodePattern() {
    setCodePatternOpen(false);
    editing.current?.focus();
  }
  function closeStructure() {
    setStructureTreeOpen(false);
    editing.current?.focus();
  }
  const [rename, setRename] = useState<{ offset: number; version: number }>();
  const canRename = useRef(false);
  const requestRename = useRef<() => void>(() => {});
  const renameAvailable =
    lang === "typescript" && !!props.renameWorkspace && editable;
  useLayoutEffect(() => {
    canRename.current = renameAvailable && !checkingDraft && !dirty && !busy;
    requestRename.current = () => {
      const pane = editing.current;
      const model = pane?.getModel();
      const position = pane?.getPosition();
      if (
        !pane ||
        !model ||
        !position ||
        pane.getSelections()?.length !== 1 ||
        pane.getDomNode()?.closest("[data-editor-composing]")
      )
        return;
      const lines = after.split(/(\r\n|\r|\n)/);
      const lineStart = lines
        .slice(0, (position.lineNumber - 1) * 2)
        .join("").length;
      const bom =
        position.lineNumber === 1 && after.startsWith("\uFEFF") ? 1 : 0;
      setRename({
        offset: lineStart + bom + position.column - 1,
        version: model.getVersionId(),
      });
    };
  });
  const viewed = useRef(false);
  function markViewed() {
    viewed.current = true;
  }
  useImperativeHandle(
    props.focusEditor,
    () => () => editing.current?.focus(),
    [],
  );
  useImperativeHandle(
    props.viewPosition,
    () => () => {
      if (!viewed.current) return;
      const pane = editing.current;
      const position = pane?.getPosition();
      if (!pane || !position) return;
      const ranges = pane.getVisibleRanges();
      if (
        ranges.length &&
        !ranges.some((range) => range.containsPosition(position))
      )
        return { line: ranges[0].startLineNumber, column: 1 };
      return { line: position.lineNumber, column: position.column };
    },
    [],
  );
  const cursor = useRef<ReturnType<typeof trackCursor> | undefined>(undefined);
  const [documentAction, setDocumentAction] = useState<{
    kind: (typeof markdownActions)[number]["kind"];
    source: MarkdownEditSource;
  }>();
  const DocumentDialog =
    documentAction?.kind === "contents" ? MarkdownContents : MarkdownList;
  const [markdownTable, setMarkdownTable] = useState<TableSource>();
  const mixedOrCr = endings === "mixed" || endings === "CR";
  const tools = useInspection(
    props.session,
    path,
    editing,
    {
      mixedOrCr,
      allowFix: editable && !checkingDraft,
    },
    props.projectFiles,
  );
  const outline = useFileOutline(lang, editing);
  const symbols = useFileSymbols(
    props.session,
    path,
    props.projectFiles,
    editing,
    props.openLocation,
    savedText,
  );
  const { clear: clearSymbols } = symbols;
  const dependencyTypes = useDependencyTypes(
    props.session,
    path,
    editing,
    !editable || !builtInStructure || checkingDraft || busy,
  );
  const formatting = useFileFormatting(props.session, path, editing, mixedOrCr);
  const { clear: clearFormatting } = formatting;
  const [shellFile, setShellFile] = useState(false);
  const callbacks = useRef(tools);
  const http = useHttpRequest(props.session, path, editable, editing);
  const openApi = useOpenApiOperations(path, editable, editing);
  const javaHttpDrafts = useJavaHttpDrafts(
    path,
    editable && !checkingDraft,
    editing,
  );
  const ktorHttpDrafts = useKtorHttpDrafts(
    props.session,
    isKotlinSource && editable && !checkingDraft,
    editing,
  );
  const javaHierarchy = useJavaHierarchy(
    props.session,
    path,
    editable && !checkingDraft && !busy,
    dirty ? undefined : after,
    editing,
    host,
    props.openLocation,
  );
  const springBeans = useSpringBeanCandidates(
    props.session,
    path,
    editable && !checkingDraft && !busy,
    dirty ? undefined : after,
    editing,
    props.openLocation,
  );
  const springPointcut = useSpringPointcutDeclaration(
    props.session,
    path,
    editable && !checkingDraft && !busy,
    dirty ? undefined : after,
    editing,
    props.openLocation,
  );
  const springKafka = useSpringKafkaTopics(
    props.session,
    path,
    editable && !checkingDraft && !busy,
    dirty ? undefined : after,
    editing,
    props.openLocation,
  );
  const cdi = useCdiNavigation(
    props.session,
    path,
    editable && !checkingDraft && !busy,
    after,
    dirty,
    editing,
    props.openLocation,
  );
  const servlet = useServletMappings(
    props.session,
    path,
    editable && !checkingDraft,
    dirty ? undefined : after,
    editing,
    props.openLocation,
  );
  const fxml = useFxmlReferences(
    props.session,
    path,
    editable && !checkingDraft,
    dirty ? undefined : after,
    editing,
    props.openLocation,
  );
  const facelets = useFaceletsReferences(
    props.session,
    path,
    editable && !checkingDraft,
    dirty ? undefined : after,
    editing,
    props.openLocation,
  );
  const jpa = useJpaDeclarations(
    props.session,
    path,
    editable && !checkingDraft,
    editing,
    props.openLocation,
    after,
  );
  const gradleCatalog = useGradleCatalog(
    props.session,
    path,
    after,
    editable && !checkingDraft && !busy,
    dirty,
    editing,
    props.openLocation,
  );
  const mavenPom = useMavenPom(
    props.session,
    path,
    after,
    editable && !checkingDraft && !busy,
    dirty,
    editing,
    props.openLocation,
  );
  const angularRelated = useAngularRelatedFiles(
    props.session,
    path,
    after,
    editable && !checkingDraft && !busy,
    dirty,
    editing,
    props.openLocation,
  );
  const jspNavigation = useJspNavigation(
    props.session,
    path,
    after,
    editable && !checkingDraft && !busy,
    dirty,
    editing,
    props.openLocation,
  );
  const thymeleaf = useThymeleafFragment(
    props.session,
    path,
    after,
    lang === "html" && editable && !checkingDraft && !busy,
    dirty,
    editing,
    props.openLocation,
  );
  const markdownUsages = useMarkdownUsages(
    props.session,
    path,
    after,
    editable && !checkingDraft && !backup && !busy,
    dirty,
    props.projectFiles,
    editing,
    props.openLocation,
  );
  const htmlStyle = useHtmlStyleSelectors(
    props.session,
    path,
    after,
    lang === "html" && editable && !checkingDraft && !busy,
    editing,
    props.openLocation,
  );
  const htmlRegistrations = useHtmlRegistrationSearch(
    props.session,
    path,
    after,
    lang === "html" &&
      /\.html?$/i.test(path) &&
      editable &&
      !checkingDraft &&
      !busy,
    editing,
    props.openLocation,
  );
  const languageServer = useLanguageServer(
    props.session,
    path,
    lang,
    editable && !checkingDraft,
    editing,
    props.openLocation,
    !dirty && !busy,
  );

  const readDocumentSymbols = builtInStructure
    ? undefined
    : (languageServer.documentSymbols ?? javaStructure?.read);
  const hasStructureTree = builtInStructure || !!readDocumentSymbols;
  const structureOpen =
    hasStructureTree && (isJava ? javaStructureOpen : props.structureTreeOpen);

  useLayoutEffect(() => {
    if (
      structureOpen &&
      javaStructure &&
      readDocumentSymbols === javaStructure.read
    )
      return javaStructure.cancel;
  }, [structureOpen, readDocumentSymbols, javaStructure]);

  const notifyLanguageServerSaved = useRef(languageServer.saved);
  useLayoutEffect(() => {
    notifyLanguageServerSaved.current = languageServer.saved;
    latest.current = props;
    callbacks.current = tools;
  });

  useLayoutEffect(() => {
    if (!host.current) return;
    const container = host.current;
    const bufferKey = JSON.stringify([latest.current.session, path]);
    // Monaco reserves root file:///lib.*.d.ts URIs and the TS Worker caches syntax
    // by URI and model version. New models restart their version at 1.
    const modelPath = builtInStructure
      ? `/grove-worktree/${latest.current.session}/${++nextTypeScriptModel}/${path.replace(/\.[^/.]+$/, (extension) => extension.toLowerCase())}`
      : `/${path}`;
    const model = editor.createModel(
      latest.current.after,
      lang,
      Uri.from({ scheme: "file", path: modelPath }),
    );
    const canSave = !!latest.current.onSave;
    const pane = editor.create(host.current, {
      ...options,
      model,
      readOnly: !canSave,
      multiCursorLimit: MAX_EDITOR_CURSORS,
      stickyScroll: {
        enabled: canSave && readStickyLinesPreference(),
      },
    });
    editing.current = pane;
    const stopHighlighting = attachTextMateHighlighting(pane, path);
    const updateShellFile = () =>
      setShellFile(supportsShfmt(path, model.getLineContent(1)));
    updateShellFile();
    callbacks.current.setShellCheckModel(model);
    const bookmarks = trackLineBookmarks(model);
    trackedBookmarks.current = bookmarks;
    viewed.current = false;
    const textFocus = pane.onDidFocusEditorText(markViewed);
    const unregisterOccurrenceActions = registerOccurrenceActions(pane);
    const unregisterStickyLines = canSave
      ? registerStickyLineActions(pane)
      : undefined;
    const postfixExpansion =
      builtInStructure && canSave
        ? registerPostfixExpansion(pane, model, setPostfixFeedback)
        : undefined;
    const renameAction =
      lang === "typescript" && latest.current.renameWorkspace
        ? pane.addAction({
            id: "grove.typescript.rename",
            label: symbolRenameLabel,
            keybindings: [KeyCode.F2],
            run: () => requestRename.current(),
          })
        : undefined;
    function endComposition() {
      delete container.dataset.editorComposing;
    }
    // Chromium EditContext's composition events do not reach workspace shortcuts.
    const compositionStart = pane.onDidCompositionStart(() => {
      container.dataset.editorComposing = "true";
      clearSymbols();
    });
    const compositionEnd = pane.onDidCompositionEnd(endComposition);
    const compositionBlur = pane.onDidBlurEditorText(endComposition);
    const selectionListener = pane.onDidChangeCursorSelection((event) => {
      const count = 1 + event.secondarySelections.length;
      if (count !== event.oldSelections?.length) setCursorCount(count);
    });
    const cursorKey = latest.current.sourceEncoding
      ? JSON.stringify([latest.current.session, path, "encoded"])
      : bufferKey;
    cursor.current = trackCursor(pane, cursorKey);
    const stop = monitor(
      model,
      path,
      latest.current.session,
      callbacks.current.report,
    );
    let cleanVersion = model.getAlternativeVersionId();
    let expected = latest.current.after;
    savedText.current = expected;
    // Remember the original buffer rather than normalizing line endings on open.
    const normalized = model.getValue(undefined, true) !== expected;
    let changed = false;
    let pendingSaveText: string | undefined;
    let uncertainSaveText: string | undefined;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let sequence = 0;
    function checkpoint() {
      clearTimeout(pending);
      pending = undefined;
      const seq = ++sequence;
      const value =
        normalized && model.getAlternativeVersionId() === cleanVersion
          ? expected
          : model.getValue(undefined, true);
      // A write may already have committed when the renderer loses the
      // acknowledgement. Both versions are valid recovery bases until then.
      const positions = bookmarks.snapshot();
      void putDraft(
        bufferKey,
        expected,
        value,
        pendingSaveText ?? uncertainSaveText,
        positions.size ? [...positions] : undefined,
        bookmarks.snapshotDraftCandidates(expected),
      )
        .then((stored) => {
          if (seq === sequence && !model.isDisposed()) mark(stored);
        })
        .catch((err) => setError(String(err)));
    }
    function loadRecovery() {
      setCheckingDraft(true);
      setRecoveryFailure("");
      pane.updateOptions({ readOnly: true });
      void getDraft(bufferKey)
        .then((d) => {
          if (model.isDisposed()) return;
          setCheckingDraft(false);
          // Older versions backed up normalized newlines even after Undo.
          const unchangedDraft =
            normalized &&
            d?.base === expected &&
            d.pendingBase === undefined &&
            d.text === model.getValue(undefined, true);
          if (d && d.text !== expected && !unchangedDraft) recover(d);
          else if (d) checkpoint();
        })
        .catch((e) => {
          if (model.isDisposed()) return;
          setCheckingDraft(false);
          // Never overwrite a recovery copy that we could not inspect.
          setRecoveryFailure(String(e));
        });
    }
    if (latest.current.onSave) {
      retryRecovery.current = loadRecovery;
      loadRecovery();
    }

    function reportDirty(next: boolean) {
      if (changed === next) return;
      changed = next;
      setDirty(next);
      bufferDirty.current = next;
      latest.current.onDirty?.(next || pendingTableCell.current);
    }

    function update() {
      callbacks.current.closeSnapshot();
      clearSymbols();
      cancelLocationReveal.current?.();
      showExcerpt(undefined);
      mark(false);
      sequence++;
      clearTimeout(pending);
      const atCleanVersion = model.getAlternativeVersionId() === cleanVersion;
      const saveUnconfirmed =
        pendingSaveText !== undefined || uncertainSaveText !== undefined;
      if (atCleanVersion && saveUnconfirmed) checkpoint();
      else pending = setTimeout(checkpoint, DRAFT_DEBOUNCE_MS);
      reportDirty(!atCleanVersion || saveUnconfirmed);
    }
    const editPositions = new Map<number, EditorPoint>();
    const listener = model.onDidChangeContent(
      ({ changes, isUndoing, isRedoing }) => {
        // Monaco orders concurrent edits from the end of the document.
        const firstChange = changes.at(-1);
        if (firstChange && !isUndoing && !isRedoing) {
          const position = model.validatePosition({
            lineNumber: firstChange.range.startLineNumber,
            column: firstChange.range.startColumn,
          });
          editPositions.set(model.getAlternativeVersionId(), {
            line: position.lineNumber,
            column: position.column,
          });
          if (editPositions.size > RECENT_EDIT_VERSIONS) {
            const oldest = editPositions.keys().next().value;
            if (oldest !== undefined) editPositions.delete(oldest);
          }
        }
        if (changes.some(({ range }) => range.startLineNumber === 1))
          updateShellFile();
        callbacks.current.clearEslint();
        clearFormatting();
        callbacks.current.clearInspection(
          firstChange?.range.startLineNumber === 1,
        );
        if (!normalized) setEndings(modelEndings(model));
        update();
      },
    );
    async function persist() {
      const write = latest.current.onSave;
      if (
        !write ||
        pane.getOption(editor.EditorOption.readOnly) ||
        pendingSaveText !== undefined ||
        !changed
      )
        return;
      if (normalized) {
        setError(
          tr(
            "改行コードが混在しているか、CR が使われています。元の改行を保つには外部エディターで保存してください。",
            "Mixed or CR line endings. Save externally to preserve them.",
          ),
        );
        return;
      }
      if (expected !== latest.current.after) {
        setError(
          tr(
            "編集中にファイルが再読み込みされました。編集内容をコピーしてから、ファイルを開き直してください。",
            "File reloaded. Copy edits before reopening.",
          ),
        );
        return;
      }
      // Keep subsequent typing out of the saved edit's undo group.
      model.pushStackElement();
      const text = model.getValue(undefined, true);
      const version = model.getAlternativeVersionId();
      const savedBufferVersion = model.getVersionId();
      const bookmarkStorage = latest.current.lineBookmarks?.store;
      const bookmarkPositions = bookmarks.snapshotForSave();
      pendingSaveText = text;
      setBusy(true);
      setError("");
      setBookmarkError("");
      const reportBookmarkSaveFailure = (prepared: boolean) => {
        if (model.isDisposed()) return;
        setBookmarkError(
          prepared
            ? tr(
                "ファイルは保存しましたが、行ブックマークの位置を確定できませんでした。開き直すと保存予定の位置を照合します。",
                "The file was saved, but line bookmark positions weren't confirmed. Reopening the file checks the positions recorded before saving.",
              )
            : tr(
                "ファイルは保存しましたが、行ブックマークの位置を記録できませんでした。目的の行を確認して登録し直してください。",
                "The file was saved, but line bookmark positions couldn't be recorded. Find the intended lines and bookmark them again.",
              ),
        );
      };
      const prepareBookmarks =
        bookmarkStorage &&
        (bookmarks.snapshot().size ||
          bookmarkStorage.entries?.some((bookmark) => bookmark.path === path))
          ? async () => {
              try {
                const complete = await bookmarkStorage.prepareSave(
                  path,
                  text,
                  await bookmarkPositions,
                );
                return async () => {
                  try {
                    await complete();
                  } catch {
                    reportBookmarkSaveFailure(true);
                  }
                };
              } catch {
                return async () => reportBookmarkSaveFailure(false);
              }
            }
          : undefined;
      try {
        // Undo restores an earlier alternative version and its surviving edit.
        let position =
          text !== expected && version > cleanVersion
            ? editPositions.get(version)
            : undefined;
        if (!position && expected !== text) {
          // Versions older than the saved model or tracking limit can still be
          // saved after Undo. Use a location where the saved text really differs.
          let offset = 0;
          const sharedLength = Math.min(expected.length, text.length);
          while (offset < sharedLength && expected[offset] === text[offset])
            offset++;
          const bom = offset > 0 && text.charCodeAt(0) === 0xfeff ? 1 : 0;
          const changedAt = model.getPositionAt(offset - bom);
          position = { line: changedAt.lineNumber, column: changedAt.column };
        }
        await write(text, position, prepareBookmarks);
        uncertainSaveText = undefined;
        pendingSaveText = undefined;
        expected = text;
        savedText.current = text;
        if (model.isDisposed()) return;
        cleanVersion = version;
        notifyLanguageServerSaved.current(model, savedBufferVersion);
        update();
        checkpoint();
      } catch (err) {
        uncertainSaveText =
          err instanceof UnchangedFileError ? undefined : text;
        pendingSaveText = undefined;
        if (!model.isDisposed()) {
          // A rejected receipt cannot prove that the rename never happened.
          reportDirty(
            uncertainSaveText !== undefined ||
              model.getAlternativeVersionId() !== cleanVersion,
          );
          setError(String(err));
        }
      } finally {
        if (!model.isDisposed()) setBusy(false);
      }
    }
    save.current = persist;
    applyCheckpoint.current = async (
      revision,
      text,
      comparedVersion,
      signal,
    ) => {
      const canApply = () =>
        !model.isDisposed() &&
        model.getVersionId() === comparedVersion &&
        !!latest.current.onSave &&
        !pane.getOption(editor.EditorOption.readOnly) &&
        pendingSaveText === undefined &&
        uncertainSaveText === undefined;
      const editorChanged = tr(
        "エディターの状態が変わりました。履歴を閉じて現在の編集を確認してください。",
        "The editor changed. Close file history and check your edits.",
      );
      if (!canApply()) throw Error(editorChanged);
      const diskChanged = tr(
        "ディスク上の内容を照合できません。編集中の内容をコピーして、ファイルを開き直してください。",
        "Couldn't verify the file on disk. Copy your edits before reopening it.",
      );
      const original = expected;
      const checked = await call(
        "checkCheckpointReplacement",
        latest.current.session,
        revision,
        path,
      ).catch(() => {
        throw Error(diskChanged);
      });
      if (signal.aborted || model.isDisposed()) return;
      if (!canApply()) throw Error(editorChanged);
      if (checked.transformed === undefined)
        throw Error(checkpointAttributesUnavailable);
      if (checked.transformed) throw Error(checkpointConversionMessage);
      if (
        checked.disk !== original ||
        expected !== original ||
        latest.current.after !== original
      )
        throw Error(diskChanged);
      replaceCheckpointText(pane, model, text, original, normalized);
      // The open modal makes the editor inert until React commits the close.
      flushSync(() => setHistory(undefined));
      if (!model.isDisposed()) pane.focus();
    };
    const saveAction = latest.current.onSave
      ? pane.addAction({
          id: "grove.file.save",
          label: tr("保存", "Save"),
          keybindings: [KeyMod.CtrlCmd | KeyCode.KeyS],
          run: persist,
        })
      : undefined;
    return () => {
      if (pending) checkpoint();
      stop();
      cursor.current?.dispose();
      cursor.current = undefined;
      editing.current = null;
      listener.dispose();
      textFocus.dispose();
      selectionListener.dispose();
      unregisterOccurrenceActions();
      unregisterStickyLines?.();
      postfixExpansion?.dispose();
      compositionStart.dispose();
      compositionEnd.dispose();
      compositionBlur.dispose();
      endComposition();
      saveAction?.dispose();
      renameAction?.dispose();
      bookmarks.dispose();
      trackedBookmarks.current = undefined;
      stopHighlighting?.();
      pane.dispose();
      model.dispose();
    };
  }, [lang, path, builtInStructure, clearSymbols, clearFormatting]);
  const selectionHistory = useSelectionHistory(
    props.session,
    path,
    editable && !checkingDraft,
    editing,
  );
  useLayoutEffect(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    if (
      !pane ||
      !model ||
      !editable ||
      checkingDraft ||
      !/\.(md|markdown)$/i.test(path)
    )
      return;
    return registerMarkdownLinkCompletion(
      pane,
      model,
      props.session,
      path,
      props.projectFiles ?? [],
    );
  }, [
    path,
    props.session,
    props.projectFiles,
    props.projectRevision,
    editable,
    checkingDraft,
  ]);
  useLayoutEffect(() => {
    const model = editing.current?.getModel();
    if (!model || (lang !== "typescript" && lang !== "javascript")) return;
    return monitorTypeScriptDiagnostics(
      model,
      props.session,
      path,
      props.projectFiles,
    );
  }, [lang, path, props.session, props.projectFiles, props.projectRevision]);
  useLayoutEffect(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    if (
      !pane ||
      !model ||
      !editable ||
      checkingDraft ||
      languageServer.providesCompletion
    )
      return;
    return registerReactPropsCompletion(
      pane,
      model,
      props.session,
      path,
      props.projectFiles,
    );
  }, [
    path,
    props.session,
    props.projectFiles,
    props.projectRevision,
    editable,
    checkingDraft,
    languageServer.providesCompletion,
  ]);
  const jumpToLocation = useCallback(
    (
      destination: EditorLocation & { selectionLength?: number },
      definitionNameLength?: number,
    ) => {
      const pane = editing.current;
      const model = pane?.getModel();
      if (!pane || !model) return;
      cancelLocationReveal.current?.();
      const position = model.validatePosition({
        lineNumber: destination.line,
        column: destination.column ?? 1,
      });
      const offset = position.column - 1;
      const renderLimit = pane.getOption(
        editor.EditorOption.stopRenderingLineAfter,
      );
      const matchLength =
        destination.selectionLength ??
        destination.excerpt?.match.length ??
        definitionNameLength ??
        1;
      const hidden =
        renderLimit >= 0 && offset + Math.max(1, matchLength) > renderLimit;
      if (hidden) {
        let text = destination.excerpt;
        if (!text) {
          const line = model.getLineContent(position.lineNumber);
          const characterLength =
            (line.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1;
          text = matchExcerpt(
            line,
            offset,
            destination.selectionLength ||
              definitionNameLength ||
              characterLength,
          );
        }
        const isDefinition = definitionNameLength !== undefined;
        const caption = isDefinition
          ? tr(
              "エディターの表示範囲外の定義",
              "Definition beyond the editor’s rendered text",
            )
          : destination.excerpt || destination.selectionLength
            ? tr(
                "エディターの表示範囲外の一致",
                "Match beyond the editor’s rendered text",
              )
            : tr(
                "エディターの表示範囲外の位置",
                "Location beyond the editor’s rendered text",
              );
        showExcerpt({
          requestedLocation:
            latest.current.location === destination ? destination : undefined,
          position,
          text,
          caption,
        });
      } else {
        showExcerpt(undefined);
      }
      const excerpt = destination.excerpt;
      const selectedName =
        excerpt?.select &&
        !hidden &&
        model
          .getLineContent(position.lineNumber)
          .startsWith(excerpt.match, offset);
      if (selectedName || (!hidden && destination.selectionLength))
        pane.setSelection(
          new Selection(
            position.lineNumber,
            position.column + matchLength,
            position.lineNumber,
            position.column,
          ),
        );
      else pane.setPosition(position);
      if (host.current?.ariaBusy === "true") draftStatus.current?.focus();
      else pane.focus();
      const frame = requestAnimationFrame(() => {
        if (editing.current !== pane || !pane.getPosition()?.equals(position))
          return;
        if (hidden)
          pane.revealLineInCenterIfOutsideViewport(position.lineNumber);
        else pane.revealPositionInCenterIfOutsideViewport(position);
      });
      const moved = hidden
        ? pane.onDidChangeCursorPosition(({ position: next }) => {
            if (!next.equals(position)) {
              showExcerpt(undefined);
              cancelLocationReveal.current?.();
            }
          })
        : undefined;
      cancelLocationReveal.current = () => {
        moved?.dispose();
        cancelAnimationFrame(frame);
        cancelLocationReveal.current = undefined;
      };
    },
    [],
  );
  const customMedia = useCustomMediaNavigation(
    props.session,
    path,
    editable &&
      !checkingDraft &&
      !busy &&
      /\.(?:css|pcss|postcss)$/i.test(path),
    editing,
    jumpToLocation,
  );
  useLayoutEffect(() => {
    if (location) {
      clearSymbols();
      jumpToLocation(location);
    }
    return () => cancelLocationReveal.current?.();
  }, [location, clearSymbols, jumpToLocation]);
  useLayoutEffect(() => {
    if (!visibleExcerpt) return;
    const highlight = excerptHighlight.current;
    const viewport = highlight?.parentElement;
    const firstLine = highlight?.getClientRects()[0];
    if (!viewport || !firstLine) return;
    const bottomWithoutScrolling = firstLine.bottom + viewport.scrollTop;
    viewport.scrollTop = Math.max(
      0,
      Math.ceil(
        bottomWithoutScrolling - viewport.getBoundingClientRect().bottom,
      ),
    );
  }, [visibleExcerpt]);
  const waitingForDraft = checkingDraft || !!backup;
  const comparisonBlocked = waitingForDraft || !!checkingBookmarks;
  const comparisonSnapshot = useCallback(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    if (!pane || !model) return;
    return {
      pane,
      model,
      version: model.getVersionId(),
      text: bufferDirty.current
        ? model.getValue(undefined, true)
        : savedText.current,
    };
  }, []);
  const openPastedComparison = useCallback(() => {
    if (comparisonBlocked) return;
    const source = comparisonSnapshot();
    if (!source || source.pane.inComposition) return;
    const selections = source.pane.getSelections();
    if (!selections?.length) return;
    const selection =
      selections.length === 1 && !selections[0].isEmpty()
        ? source.model.getValueInRange(selections[0])
        : undefined;
    setPastedSource({
      ...source,
      selection,
      multiple: selections.length > 1,
    });
  }, [comparisonBlocked, comparisonSnapshot]);
  useLayoutEffect(() => {
    if (comparisonBlocked) return;
    const action = editing.current?.addAction({
      id: "grove.comparePasted",
      label: pastedComparisonTitle,
      contextMenuGroupId: "navigation",
      run: openPastedComparison,
    });
    return () => action?.dispose();
  }, [path, props.session, comparisonBlocked, openPastedComparison]);

  useLayoutEffect(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    if (
      !pane ||
      !model ||
      !editable ||
      waitingForDraft ||
      busy ||
      !/\.ya?ml$/i.test(path)
    )
      return;
    return registerYamlAliasCompletion(pane, model);
  }, [path, props.session, editable, waitingForDraft, busy]);
  const generatedXPath = useGeneratedXPath(
    props.session,
    path,
    lang === "xml" && !waitingForDraft,
    editing,
  );
  const jsonSchema = useJsonSchema(
    props.session,
    path,
    props.projectFiles,
    editing,
    isJsonFile && !waitingForDraft,
  );
  const canEditMarkdown =
    editable &&
    !busy &&
    !mixedOrCr &&
    !waitingForDraft &&
    !editMacros.indicator;
  const imageInsertion = useMarkdownImageInsertion(
    props.session,
    path,
    canEditMarkdown,
    editing,
    props.projectFiles,
  );
  const listFormatAvailable = canEditMarkdown && /\.(md|markdown)$/i.test(path);
  const openListFormat = useCallback(() => {
    const pane = editing.current;
    const model = pane?.getModel();
    const selections = pane?.getSelections();
    if (
      !listFormatAvailable ||
      !pane ||
      !model ||
      !selections?.length ||
      pane.inComposition ||
      pane.getDomNode()?.closest("[data-editor-composing]")
    )
      return;
    setDocumentAction({
      kind: "listFormat",
      source: {
        path,
        session: props.session,
        model,
        line: selections[0].positionLineNumber,
        version: model.getVersionId(),
        text: model.getValue(),
        listSelection: selections.length === 1 ? selections[0] : "multiple",
      },
    });
  }, [listFormatAvailable, path, props.session]);
  useLayoutEffect(() => {
    if (!listFormatAvailable) return;
    const action = editing.current?.addAction({
      id: "grove.markdown.listFormat",
      label: listFormatTitle,
      contextMenuGroupId: "1_modification",
      precondition: "!editorReadonly",
      run: openListFormat,
    });
    return () => action?.dispose();
  }, [listFormatAvailable, openListFormat]);

  const markdownFormat = useMarkdownFormat(
    props.session,
    path,
    canEditMarkdown,
    editing,
  );
  const yamlRename = useYamlRename({
    session: props.session,
    path,
    available:
      editable &&
      !busy &&
      !mixedOrCr &&
      !waitingForDraft &&
      !editMacros.indicator,
    diskText: after,
    editorRef: editing,
  });
  const codeBlock = useMarkdownCodeBlock(
    props.session,
    path,
    canEditMarkdown,
    editing,
  );
  const fill = useMarkdownFill(props.session, path, canEditMarkdown, editing);
  const javaValueFlow = useJavaValueFlow(
    props.session,
    path,
    editing,
    javaCodePatternAvailable && editable && !waitingForDraft,
  );
  const snippet = useMarkdownSnippet(
    props.session,
    path,
    editable &&
      !busy &&
      !waitingForDraft &&
      !mixedOrCr &&
      !editMacros.indicator,
    editing,
  );
  const addLineBookmark = useEditorLineBookmarks(
    path,
    editing,
    trackedBookmarks,
    props.lineBookmarks,
    waitingForDraft,
    setBookmarkError,
  );

  useLayoutEffect(() => {
    editing.current?.updateOptions({ readOnly: !editable || checkingDraft });
  }, [editable, checkingDraft]);

  const { claimOpenFocus, focusAfterReopen } = props;
  useLayoutEffect(() => {
    if (
      !claimOpenFocus?.() &&
      !(focusAfterReopen && document.activeElement === document.body)
    )
      return;
    if (checkingDraft || checkingBookmarks) draftStatus.current?.focus();
    else editing.current?.focus();
  }, [claimOpenFocus, focusAfterReopen, checkingDraft, checkingBookmarks]);
  useLayoutEffect(() => {
    const status = draftStatus.current;
    if (!status || checkingDraft || checkingBookmarks) return;
    function resumeFocus() {
      if (
        document.activeElement !== status ||
        host.current?.ariaBusy === "true"
      )
        return;
      const recoveryControl = draftSummary.current ?? retryButton.current;
      if (recoveryControl) recoveryControl.focus();
      else editing.current?.focus();
    }
    // A dialog can restore focus while React is committing its removal.
    // React's synthetic focus handler does not run during that commit.
    const onReturn = () => queueMicrotask(resumeFocus);
    status.addEventListener("focus", onReturn);
    resumeFocus();
    return () => status.removeEventListener("focus", onReturn);
  }, [checkingDraft, checkingBookmarks]);
  return (
    <div className={`${editorFrame} gc-file-editor`}>
      <FileActionBar
        isEditorComposing={() =>
          host.current?.dataset.editorComposing === "true"
        }
        status={
          <span
            ref={draftStatus}
            tabIndex={-1}
            data-pane-entry={checkingDraft || checkingBookmarks || undefined}
          >
            {checkingDraft
              ? tr("下書きを確認中…", "Checking draft…")
              : checkingBookmarks
                ? tr("行ブックマークを読み込み中…", "Loading line bookmarks…")
                : dirty
                  ? written
                    ? tr("未保存・下書きあり", "Modified · backed up")
                    : tr("未保存", "Modified")
                  : editable
                    ? tr("保存済み", "Saved")
                    : tr("読み取り専用", "Read only")}
          </span>
        }
        save={
          onSave && (
            <button
              className={`${editorAction} enabled:bg-grove-sel enabled:text-grove-green`}
              type="button"
              disabled={!dirty || busy}
              title={busy ? tr("保存中…", "Saving…") : tr("保存", "Save")}
              onClick={() => save.current()}
            >
              <Save size={14} aria-hidden="true" />
              <span className="gc-file-save-label">
                {busy ? tr("保存中…", "Saving…") : tr("保存", "Save")}
              </span>
            </button>
          )
        }
      >
        <FileActionGroup label={tr("検索と移動", "Find and navigate")}>
          <FileAction terms="ファイル構造 File structure outline">
            {outline.toolbar}
          </FileAction>
          {editable && /\.ya?ml$/i.test(path) && (
            <FileAction terms="YAML アンカー エイリアス 参照 未使用 YAML anchors aliases references unused">
              <YamlAnchorAction
                jump={(line, column, length) =>
                  jumpToLocation({ line, column, selectionLength: length })
                }
                editing={editing}
                waiting={checkingDraft || busy}
              />
            </FileAction>
          )}
          <FileAction terms="構造ツリー Structure tree">
            {hasStructureTree && (
              <button
                className={editorAction}
                type="button"
                ref={structureTreeTrigger}
                title={structureTreeLabel}
                aria-expanded={structureOpen}
                aria-controls={structureOpen ? structureTreeId : undefined}
                onClick={(event) => {
                  if (structureOpen) closeStructure();
                  else {
                    event.currentTarget.focus();
                    setStructureTreeOpen(true);
                  }
                }}
              >
                <AccountTree size={14} aria-hidden="true" />
                <span data-file-action-label className="@max-[560px]:sr-only">
                  {structureTreeLabel}
                </span>
              </button>
            )}
          </FileAction>
          <FileAction terms="構文検索 Code pattern search">
            {builtInStructure && (
              <button
                className={editorAction}
                title={codePatternLabel()}
                type="button"
                aria-expanded={codePatternOpen}
                aria-controls={codePatternOpen ? codePatternPanelId : undefined}
                disabled={waitingForDraft}
                onClick={() => {
                  if (codePatternOpen) closeCodePattern();
                  else setCodePatternOpen(true);
                }}
              >
                <Search
                  size={14}
                  aria-hidden="true"
                  data-file-action-abbreviation
                  className="@min-[540px]:hidden"
                />
                <span data-file-action-label className="@max-[540px]:sr-only">
                  {codePatternLabel()}
                </span>
              </button>
            )}
          </FileAction>
          <FileAction terms="構文検索 Code pattern search">
            {javaCodePatternAvailable && !waitingForDraft && (
              <button
                ref={javaCodePatternTrigger}
                type="button"
                className={editorAction}
                title={javaCodePatternLabel()}
                aria-expanded={javaCodePatternOpen}
                aria-controls={
                  javaCodePatternOpen ? javaCodePatternId : undefined
                }
                onClick={() => setJavaCodePatternOpen(!javaCodePatternOpen)}
              >
                <Search
                  size={14}
                  aria-hidden="true"
                  data-file-action-abbreviation
                  className="@min-[540px]:hidden"
                />
                <span data-file-action-label className="@max-[540px]:sr-only">
                  {javaCodePatternLabel()}
                </span>
              </button>
            )}
          </FileAction>
          {javaValueFlow.action}
          <FileAction terms="構文検索 Code pattern search Kotlin">
            {editable && isKotlinSource && (
              <button
                className={editorAction}
                type="button"
                title={kotlinCodePatternLabel}
                aria-expanded={kotlinCodePatternOpen}
                disabled={waitingForDraft}
                onClick={() => {
                  if (kotlinCodePatternOpen) editing.current?.focus();
                  setKotlinCodePatternOpen(!kotlinCodePatternOpen);
                }}
              >
                <Search
                  size={14}
                  aria-hidden="true"
                  data-file-action-abbreviation
                  className="@min-[540px]:hidden"
                />
                <span data-file-action-label className="@max-[540px]:sr-only">
                  {kotlinCodePatternLabel}
                </span>
              </button>
            )}
          </FileAction>
          <FileAction terms="翻訳の定義を探す Find translation definitions">
            {javaCodePatternAvailable && editable && !waitingForDraft && (
              <JavaBundleReference
                session={props.session}
                path={path}
                saved={after}
                dirty={dirty}
                pane={editing}
                openLocation={props.openLocation}
              />
            )}
          </FileAction>
          <FileAction terms="JSON スキーマ JSON Schema">
            {isJsonFile && jsonSchema.action}
          </FileAction>
          <FileAction terms="JSONPath">
            {isJsonFile && (
              <button
                className={editorAction}
                type="button"
                aria-expanded={jsonPathOpen}
                disabled={waitingForDraft}
                onClick={() => setJsonPathOpen((open) => !open)}
              >
                JSONPath
              </button>
            )}
          </FileAction>
          <FileAction terms="XPath を生成 Generate XPath XML パス コピー">
            {generatedXPath.action}
          </FileAction>
          <FileAction terms="XPath">
            {lang === "xml" && (
              <button
                className={editorAction}
                type="button"
                aria-expanded={xpathOpen}
                onClick={() => setXPathOpen((open) => !open)}
              >
                XPath
              </button>
            )}
          </FileAction>
          <FileAction terms="依存経路 Dependency paths pnpm">
            {isPnpmLockfile && (
              <button
                className={editorAction}
                type="button"
                aria-expanded={pnpmPathsOpen}
                onClick={() => setPnpmPathsOpen((open) => !open)}
              >
                {pnpmPathsLabel()}
              </button>
            )}
          </FileAction>
          <FileAction terms="ファイルの変更履歴 File history チェックポイント checkpoint">
            {onSave && props.historyPoints && (
              <button
                className={editorAction}
                type="button"
                aria-label={fileHistoryTitle}
                title={fileHistoryTitle}
                disabled={busy}
                onClick={() => {
                  const pane = editing.current;
                  const model = pane?.getModel();
                  if (!model || !pane || !props.historyPoints) return;
                  const version = model.getVersionId();
                  const apply = applyCheckpoint.current;
                  setHistory({
                    current: model.getValue(undefined, true),
                    points: props.historyPoints,
                    apply:
                      apply && !pane.getOption(editor.EditorOption.readOnly)
                        ? (revision, text, signal) =>
                            apply(revision, text, version, signal)
                        : undefined,
                  });
                }}
              >
                <History size={14} aria-hidden="true" />
                <span
                  data-file-action-label
                  className="hidden @min-[540px]:inline"
                >
                  {tr("変更履歴", "History")}
                </span>
              </button>
            )}
          </FileAction>
          <FileAction terms="選択範囲の Git 履歴 Git history for selection 行の変更">
            {selectionHistory.action}
          </FileAction>
          <FileAction terms="現在行をブックマーク Bookmark current line">
            {props.lineBookmarks && (
              <button
                className={editorAction}
                type="button"
                disabled={!props.lineBookmarks.store.entries || waitingForDraft}
                onClick={addLineBookmark}
              >
                <Bookmark aria-hidden="true" />
                {tr("現在行をブックマーク", "Bookmark current line")}
              </button>
            )}
          </FileAction>
          <FileAction terms="Markdown 見出しへのリンクを検索 Find links to heading">
            {markdownUsages.toolbar}
          </FileAction>
          <FileAction terms="行ごとの変更者 Line authors Git blame">
            {editable && (
              <button
                type="button"
                className={editorAction}
                disabled={waitingForDraft}
                onClick={() => {
                  const pane = editing.current;
                  const model = pane?.getModel();
                  const position = pane?.getPosition();
                  if (
                    !model ||
                    !position ||
                    pane?.getDomNode()?.closest("[data-editor-composing]")
                  )
                    return;
                  setAuthorView({
                    session: props.session,
                    path,
                    source: model.getValue(editor.EndOfLinePreference.LF, true),
                    line: position.lineNumber,
                  });
                }}
              >
                {gitLineAuthorsTitle}
              </button>
            )}
          </FileAction>
          {servlet.toolbar && (
            <FileAction terms="Servlet マッピング Servlet mappings web.xml url-pattern">
              {servlet.toolbar}
            </FileAction>
          )}
          <FileAction terms="Facelets の EL 参照 Facelets EL references Bean getter setter">
            {facelets.toolbar}
          </FileAction>
          <FileAction terms="FXML の参照 FXML references">
            {fxml.toolbar}
          </FileAction>
          {editable && (
            <>
              {symbols.toolbar}
              <FileAction terms="Java の型階層 Java type hierarchy extends implements 継承 実装">
                {javaHierarchy.typeAction}
              </FileAction>
              <FileAction terms="Java のメソッド階層 Java method hierarchy override 継承 オーバーライド 実装">
                {javaHierarchy.methodAction}
              </FileAction>
              <FileAction terms="Spring Bean の候補 Spring bean candidates Autowired injection Qualifier 注入 SpEL PreAuthorize PostAuthorize 参照">
                {springBeans.toolbar}
              </FileAction>
              <FileAction terms="ポイントカットの宣言を開く Spring AOP Open pointcut declaration">
                {springPointcut.toolbar}
              </FileAction>
              <FileAction terms="CDI の注入先 CDI injection targets Jakarta Inject Bean Produces">
                {cdi.toolbar}
              </FileAction>
              <FileAction terms="依存の型宣言 Dependency type declaration">
                {builtInStructure && dependencyTypes.toolbar}
              </FileAction>
              <FileAction terms="Gradle カタログを探す Find in Gradle catalog libs.versions.toml">
                {gradleCatalog.toolbar}
              </FileAction>
              <FileAction terms="Maven の宣言を探す Find Maven declaration pom.xml parent properties profile 親 POM プロパティ">
                {mavenPom.toolbar}
              </FileAction>
              <FileAction terms="Angular の関連ファイル Angular related files">
                {angularRelated.toolbar}
              </FileAction>
              <FileAction terms="Thymeleaf フラグメントを探す Find Thymeleaf fragment">
                {thymeleaf.toolbar}
              </FileAction>
              <FileAction terms="JSP のインクルード先を探す Find JSP include JSPX 静的 directive JSPF">
                {jspNavigation.includeAction}
              </FileAction>
              <FileAction terms="JSP の Bean 宣言を探す Find JSP bean declaration JSPX useBean class type Java">
                {jspNavigation.beanAction}
              </FileAction>
              <FileAction terms="CSS セレクターを探す Find CSS selectors">
                {htmlStyle.toolbar}
              </FileAction>
              {htmlRegistrations.toolbar}
              {customMedia.toolbar}
            </>
          )}
          <FileAction terms="クリップボード 貼り付けたテキストと比較 Clipboard Compare with pasted text">
            <button
              className={editorAction}
              type="button"
              aria-label={pastedComparisonTitle}
              aria-haspopup="dialog"
              title={pastedComparisonTitle}
              disabled={comparisonBlocked}
              onClick={openPastedComparison}
            >
              <ClipboardPaste size={14} aria-hidden="true" />
              <span data-file-action-label className="@max-[540px]:sr-only">
                {pastedComparisonTitle}
              </span>
            </button>
          </FileAction>
          <FileAction terms="別のファイルと比較 Compare with another file">
            {props.projectFiles && (
              <button
                className={editorAction}
                type="button"
                aria-label={compareEditorFileTitle}
                aria-haspopup="dialog"
                title={compareEditorFileTitle}
                disabled={comparisonBlocked}
                onClick={() => setComparisonSource(comparisonSnapshot())}
              >
                <SquareStack size={14} aria-hidden="true" />
                <span data-file-action-label className="@max-[540px]:sr-only">
                  {compareEditorFileTitle}
                </span>
              </button>
            )}
          </FileAction>
        </FileActionGroup>
        <FileActionGroup label={tr("編集", "Edit")}>
          {tableFormat && (
            <FileAction terms="表で編集 Edit as table CSV TSV">
              <DelimitedTableAction
                editing={editing}
                format={tableFormat}
                path={path}
                endings={endings}
                waiting={
                  waitingForDraft || !!checkingBookmarks || !!recoveryFailure
                }
                readOnly={!editable}
                dirty={dirty}
                busy={busy}
                error={error}
                currentBase={() => savedText.current === latest.current.after}
                onPendingCell={reportPendingTableInput}
                save={() => save.current()}
              />
            </FileAction>
          )}
          <FileAction
            terms={`文字コード Encoding UTF-8 ${props.encodingChoices?.flatMap(({ names }) => names).join(" ") ?? ""}`}
          >
            {props.encodingChoices && (
              <select
                aria-label={tr("文字コード", "Encoding")}
                className="w-[76px]! text-xs"
                disabled={!editable || checkingDraft || dirty || busy}
                value="utf-8"
                onChange={(event) => {
                  const pane = editing.current;
                  if (
                    !pane ||
                    pane.getDomNode()?.closest("[data-editor-composing]")
                  )
                    return;
                  props.encodingChoices
                    ?.find(
                      ({ encoding }) => encoding === event.currentTarget.value,
                    )
                    ?.open();
                }}
              >
                <option value="utf-8">UTF-8</option>
                {props.encodingChoices.map(({ encoding, names }) => (
                  <option key={encoding} value={encoding}>
                    {tr(...names)}
                  </option>
                ))}
              </select>
            )}
          </FileAction>
          <FileAction
            terms={`UTF-8 で開く Open as UTF-8 文字コード Encoding ${props.sourceEncoding?.names.join(" ") ?? ""}`}
          >
            {props.sourceEncoding && (
              <>
                <span>{tr(...props.sourceEncoding.names)}</span>
                <button
                  type="button"
                  className={editorAction}
                  onClick={props.sourceEncoding.reopenUtf8}
                >
                  {tr("UTF-8 で開く", "Open as UTF-8")}
                </button>
              </>
            )}
          </FileAction>
          <FileAction terms="改行コード Line endings LF CRLF">
            {editable &&
              (endings === "LF" || endings === "CRLF" ? (
                <select
                  aria-label={tr("改行コード", "Line endings")}
                  value={endings}
                  className="w-auto! text-xs"
                  disabled={busy || checkingDraft}
                  onChange={(event) => {
                    const pane = editing.current;
                    const model = pane?.getModel();
                    if (
                      !pane ||
                      !model ||
                      pane.getOption(editor.EditorOption.readOnly)
                    )
                      return;
                    changeEndings(model, event.currentTarget.value);
                    pane.focus();
                  }}
                >
                  <option value="LF">LF</option>
                  <option value="CRLF">CRLF</option>
                </select>
              ) : (
                <span className="text-grove-dim">
                  {endings === "mixed"
                    ? tr("改行混在", "Mixed EOL")
                    : endings === "CR"
                      ? "CR"
                      : tr("改行なし", "No line breaks")}
                </span>
              ))}
          </FileAction>
          <FileAction terms="文字列を翻訳へ移す Externalize string">
            {javaCodePatternAvailable &&
              editable &&
              !waitingForDraft &&
              props.renameWorkspace && (
                <JavaExternalization
                  key={JSON.stringify([props.session, path])}
                  session={props.session}
                  path={path}
                  saved={after}
                  dirty={dirty || busy}
                  pane={editing}
                  workspace={props.renameWorkspace}
                />
              )}
          </FileAction>
          <FileAction terms="複数カーソル Multiple cursors">
            {editable && (
              <button
                className={editorAction}
                type="button"
                aria-expanded={multiCursorOpen}
                aria-controls={multiCursorOpen ? multiCursorPanel : undefined}
                onClick={() => setMultiCursorOpen((open) => !open)}
              >
                {tr("複数カーソル", "Multiple cursors")}
                <ChevronDown
                  size={14}
                  aria-hidden="true"
                  className={multiCursorOpen ? "rotate-180" : undefined}
                />
              </button>
            )}
          </FileAction>
          {editable && (
            <>
              <FileAction terms={`${symbolRenameNames.join(" ")} (F2)`}>
                {renameAvailable && (
                  <button
                    type="button"
                    className={editorAction}
                    title={`${symbolRenameLabel} (F2)`}
                    aria-label={symbolRenameLabel}
                    onClick={() => requestRename.current()}
                  >
                    <Pencil size={14} aria-hidden="true" />
                    <span
                      data-file-action-label
                      className="hidden @min-[700px]:inline"
                    >
                      {tr("名前を変更", "Rename")}
                    </span>
                  </button>
                )}
              </FileAction>
              {!checkingDraft && (
                <>
                  {/\.(md|markdown)$/i.test(path) &&
                    markdownActions.map(({ kind, title, Icon, terms }) => (
                      <FileAction key={kind} terms={terms}>
                        <button
                          type="button"
                          className={editorAction}
                          aria-haspopup="dialog"
                          title={title}
                          disabled={
                            (kind !== "contents" && !!editMacros.indicator) ||
                            busy ||
                            mixedOrCr ||
                            waitingForDraft
                          }
                          onClick={() => {
                            if (kind === "listFormat") return openListFormat();
                            const pane = editing.current;
                            const model = pane?.getModel();
                            const position = pane?.getPosition();
                            if (model && position)
                              setDocumentAction({
                                kind,
                                source: {
                                  path,
                                  session: props.session,
                                  model,
                                  line: position.lineNumber,
                                  version: model.getVersionId(),
                                  text: model.getValue(),
                                },
                              });
                          }}
                        >
                          <Icon aria-hidden="true" />
                          <span
                            data-file-action-label
                            className="@max-[560px]:sr-only"
                          >
                            {title}
                          </span>
                        </button>
                      </FileAction>
                    ))}
                  {/\.(md|markdown)$/i.test(path) && (
                    <FileAction terms="Markdown の表 Markdown table GFM">
                      <button
                        type="button"
                        className={editorAction}
                        aria-haspopup="dialog"
                        title={markdownTableTitle}
                        disabled={busy || mixedOrCr || waitingForDraft}
                        onClick={() => {
                          const pane = editing.current;
                          const model = pane?.getModel();
                          const position = pane?.getPosition();
                          if (model && position)
                            setMarkdownTable({
                              path,
                              session: props.session,
                              model,
                              line: position.lineNumber,
                              column: position.column,
                              version: model.getVersionId(),
                              text: model.getValue(),
                            });
                        }}
                      >
                        <TableIcon aria-hidden="true" />
                        <span
                          data-file-action-label
                          className="@max-[560px]:sr-only"
                        >
                          {markdownTableTitle}
                        </span>
                      </button>
                    </FileAction>
                  )}
                  <FileAction terms="Markdown 画像を挿入 図 Insert Markdown image picture">
                    {imageInsertion.action}
                  </FileAction>
                  <FileAction terms="Markdown の書式 見出し 段落 本文 heading paragraph body text 太字 斜体 取り消し線 インラインコード Format Markdown bold italic strikethrough inline code">
                    {markdownFormat.action}
                  </FileAction>
                  <FileAction terms="Markdown リンクを挿入 URL Insert Markdown link">
                    {markdownFormat.linkAction}
                  </FileAction>
                  <FileAction terms="Markdown の段落を折り返す 幅 Fill Paragraph wrap">
                    {fill.action}
                  </FileAction>
                  {formatting.prettier}
                  {shellFile && formatting.shfmt}
                  <FileAction terms="選択範囲を囲む Wrap selection">
                    {(lang === "javascript" || lang === "typescript") && (
                      <SurroundStatements
                        path={path}
                        language={lang}
                        available={!busy && !mixedOrCr}
                        diskText={after}
                        editorRef={editing}
                      />
                    )}
                  </FileAction>
                  {builtInStructure && (
                    <FileAction terms="入れ子の if をまとめる Join nested if">
                      <JoinNestedIf
                        key={JSON.stringify([props.session, path])}
                        path={path}
                        language={lang}
                        available={!busy && !mixedOrCr}
                        diskText={after}
                        editorRef={editing}
                      />
                    </FileAction>
                  )}
                  {yamlRename.action && (
                    <FileAction terms="YAML アンカー名を変更 エイリアス Rename YAML anchor alias F2">
                      {yamlRename.action}
                    </FileAction>
                  )}
                  {lang === "xml" &&
                    xmlFileActions.map(({ mode, terms }) => (
                      <FileAction key={mode} terms={terms}>
                        <XmlRefactoring
                          key={JSON.stringify([props.session, path])}
                          mode={mode}
                          path={path}
                          available={!busy && !mixedOrCr && !waitingForDraft}
                          diskText={after}
                          editorRef={editing}
                        />
                      </FileAction>
                    ))}
                  <FileAction terms="スクラッチで計算 Calculate with scratch">
                    <FileScratchCalculation
                      key={JSON.stringify([props.session, path])}
                      path={path}
                      editorRef={editing}
                      disabled={busy || mixedOrCr || waitingForDraft}
                      diskText={after}
                    />
                  </FileAction>
                  <FileAction terms="定型コード Snippets">
                    <FileSnippets editorRef={editing} />
                  </FileAction>
                  <FileAction terms="著作権通知 Copyright notice">
                    {copyrightCommentPrefix(path) && (
                      <CopyrightNotice
                        key={JSON.stringify([props.session, path])}
                        path={path}
                        editorRef={editing}
                        disabled={busy}
                        mixedOrCr={mixedOrCr}
                      />
                    )}
                  </FileAction>
                  {codeBlock.action && (
                    <FileAction terms="Markdown コードブロックを作成 選択行 Create code block fence">
                      {codeBlock.action}
                    </FileAction>
                  )}
                  {snippet.action && (
                    <FileAction terms="Markdown のコード例 構文 補完 Check Markdown snippet syntax completion JavaScript TypeScript">
                      {snippet.action}
                    </FileAction>
                  )}
                  <FileAction terms="編集マクロ Edit macros">
                    {editMacros.toolbar}
                  </FileAction>
                  <FileAction terms="Spring Boot 設定候補 Spring Boot suggestions properties">
                    {/^application[^/]*\.properties$/.test(
                      path.split("/").at(-1) ?? "",
                    ) && (
                      <SpringProperties
                        key={JSON.stringify([props.session, path])}
                        session={props.session}
                        path={path}
                        editorRef={editing}
                      />
                    )}
                  </FileAction>
                </>
              )}
            </>
          )}
        </FileActionGroup>
        <FileActionGroup label={tr("検査とプレビュー", "Inspect and preview")}>
          {/\.(md|markdown)$/i.test(path) && (
            <FileAction terms="HTML に書き出す Export to HTML Markdown">
              <MarkdownExport
                path={path}
                editing={editing}
                waiting={waitingForDraft}
              />
            </FileAction>
          )}
          {/\.(md|markdown)$/i.test(path) && (
            <FileAction terms="PDF に書き出す Export to PDF Markdown">
              <MarkdownExport
                format="pdf"
                path={path}
                editing={editing}
                waiting={waitingForDraft}
              />
            </FileAction>
          )}
          {/\.(md|markdown)$/i.test(path) && (
            <FileAction terms="Word に書き出す Export to Word DOCX Markdown">
              <MarkdownExport
                format="docx"
                path={path}
                editing={editing}
                waiting={waitingForDraft}
              />
            </FileAction>
          )}
          <FileAction terms="ノートブックを表示 Show notebook">
            {isNotebook && (
              <button
                className={editorAction}
                type="button"
                aria-expanded={notebookOpen}
                disabled={waitingForDraft}
                onClick={() => setNotebookOpen((open) => !open)}
              >
                {tr("ノートブックを表示", "Show notebook")}
              </button>
            )}
          </FileAction>
          <FileAction terms="Helm の変更を比較 Compare Helm changes">
            {isHelmChart && editable && (
              <button
                ref={helmReviewOpener}
                className={editorAction}
                type="button"
                aria-expanded={helmReviewOpen}
                onClick={() => setHelmReviewOpen((open) => !open)}
              >
                {helmReviewTitle}
              </button>
            )}
          </FileAction>
          {editable && (
            <>
              {tools.toolbar}
              <FileAction terms="OpenAPI の操作 OpenAPI operations">
                {openApi.toolbar}
              </FileAction>
              <FileAction terms="Lombok の生成結果 Lombok generated source">
                {path.endsWith(".java") &&
                  !/(?:^|\/)(?:module|package)-info\.java$/.test(path) &&
                  !checkingDraft &&
                  !busy && (
                    <LombokPreview
                      key={JSON.stringify([props.session, path])}
                      session={props.session}
                      path={path}
                      saved={after}
                      dirty={dirty}
                      editing={editing}
                    />
                  )}
              </FileAction>
              {javaHttpDrafts.toolbar}
              {ktorHttpDrafts.toolbar}
              <FileAction terms="Kafka トピック Kafka topics">
                {springKafka.toolbar}
              </FileAction>
              <FileAction terms="JPA の宣言 JPA declarations Jakarta Data Find 引数">
                {jpa.toolbar}
              </FileAction>
            </>
          )}
        </FileActionGroup>
        <FileActionGroup label={tr("実行と接続", "Run and connect")}>
          {editable && (
            <>
              <FileAction terms="Java を実行またはデバッグ Run or debug Java">
                {props.onJavaRunChange &&
                  path.endsWith(".java") &&
                  !/(?:^|\/)(?:module|package)-info\.java$/.test(path) && (
                    <JavaRunLaunch
                      session={props.session}
                      path={path}
                      source={after}
                      selectedLine={() =>
                        editing.current?.getPosition()?.lineNumber ?? 1
                      }
                      disabled={checkingDraft || dirty || busy}
                      refresh={props.onJavaRunChange}
                    />
                  )}
              </FileAction>
              {props.onNodeRunChange && scriptRunner && (
                <FileAction terms={scriptLaunchTitles[scriptRunner].join(" ")}>
                  <NodeRunLaunch
                    runner={scriptRunner}
                    session={props.session}
                    path={path}
                    source={after}
                    selectedLine={() =>
                      editing.current?.getPosition()?.lineNumber ?? 1
                    }
                    disabled={checkingDraft || dirty || busy}
                    onRunChange={props.onNodeRunChange}
                  />
                </FileAction>
              )}
              {http.toolbar}
              <FileAction terms="言語サーバー Language server LSP">
                {languageServer.toolbar}
              </FileAction>
            </>
          )}
        </FileActionGroup>
      </FileActionBar>
      {(editMacros.indicator || (editable && cursorCount >= 2)) && (
        <div className="flex shrink-0 flex-wrap gap-x-3 px-2 py-1">
          {editMacros.indicator}
          {editable && cursorCount >= 2 && (
            <output>
              {tr(
                `カーソル ${cursorCount.toLocaleString("ja")} 個`,
                `${cursorCount.toLocaleString("en")} cursors`,
              )}
              {cursorCount === MAX_EDITOR_CURSORS && tr("（上限）", " (limit)")}
            </output>
          )}
        </div>
      )}
      {outline.notice}
      {checkingBookmarks && !checkingDraft && (
        <div className="border-b border-grove-line px-2 py-1 text-amber-300">
          <span>
            {tr(
              "読み込み前に編集すると、登録した行を追跡できないことがあります。",
              "Editing before bookmarks load can lose track of bookmarked lines.",
            )}
          </span>
          <button
            className={editorAction}
            type="button"
            onClick={() => {
              setSkipBookmarkWait(true);
              draftStatus.current?.focus();
            }}
          >
            {tr(
              "ブックマークを待たずに編集",
              "Edit without waiting for bookmarks",
            )}
          </button>
        </div>
      )}

      {editable &&
        isKotlinSource &&
        kotlinCodePatternOpen &&
        !waitingForDraft && (
          <KotlinCodePatternPanel
            sessionId={props.session}
            editorRef={editing}
            close={() => {
              setKotlinCodePatternOpen(false);
              editing.current?.focus();
            }}
          />
        )}
      {editMacros.panel}
      {fill.panel}
      {yamlRename.panel}
      {codeBlock.panel}
      {snippet.panel}
      {props.encodingError && (
        <div role="alert" className={editorError}>
          {props.encodingError}
        </div>
      )}
      {editable && builtInStructure && (
        <output
          className={
            postfixFeedback ? "border-b border-grove-line px-3 py-1" : "sr-only"
          }
        >
          {postfixFeedback}
        </output>
      )}
      {rename && props.renameWorkspace && (
        <SymbolRenameDialog
          session={props.session}
          path={path}
          offset={rename.offset}
          source={after}
          usable={() =>
            canRename.current &&
            editing.current?.getModel()?.getVersionId() === rename.version
          }
          close={() => {
            setRename(undefined);
            requestAnimationFrame(() => editing.current?.focus());
          }}
          workspace={props.renameWorkspace}
        />
      )}
      {editable && multiCursorOpen && (
        <MultiCursorActions
          id={multiCursorPanel}
          editorRef={editing}
          cursorCount={cursorCount}
        />
      )}
      {recoveryFailure && (
        <div role="alert" className={editorError}>
          {tr(
            "下書きの確認に失敗しました。",
            "Could not check the recovery copy.",
          )}
          {recoveryFailure}
          <button
            type="button"
            className={editorAction}
            ref={retryButton}
            onClick={() => {
              retryRecovery.current();
              draftStatus.current?.focus();
            }}
          >
            {tr("下書きを再確認", "Retry recovery")}
          </button>
        </div>
      )}
      {backup && (
        <DraftRecovery
          summaryRef={draftSummary}
          backup={backup}
          after={after}
          onRestore={() => {
            const pane = editing.current;
            const model = pane?.getModel();
            if (pane && model) {
              pane.updateOptions({ readOnly: false });
              const restored = restoreEditorText(pane, model, backup.text);
              if (!restored) {
                pane.updateOptions({ readOnly: true });
                setRestoreFailed(true);
                return;
              }
              if (model.getValue(undefined, true) === backup.text) {
                trackedBookmarks.current?.restoreDraft(
                  backup.bookmarkPositions,
                  backup.base,
                  backup.unverifiedBookmarkPositions,
                );
              }
              setRestoredDraft(!backup.unverifiedBookmarkPositions?.length);
              setRestoreFailed(false);
              recover(undefined);
              cursor.current?.restore();
              pane.focus();
            }
          }}
          onDiscard={async () => {
            await putDraft(backup.key, after, after);
            setRestoreFailed(false);
            recover(undefined);
          }}
        />
      )}
      {visibleExcerpt && (
        <output className="flex max-h-[30%] flex-col border-b border-grove-line bg-[#1a211e] px-3 py-2">
          <span className="mb-1 shrink-0">
            <strong>
              {tr(
                `${visibleExcerpt.position.lineNumber} 行・${visibleExcerpt.position.column} 列`,
                `Line ${visibleExcerpt.position.lineNumber}, column ${visibleExcerpt.position.column}`,
              )}
            </strong>
            {" · "}
            {visibleExcerpt.caption}
          </span>
          <code className="min-h-0 overflow-auto wrap-anywhere whitespace-pre-wrap text-[#d7dfdb]">
            {visibleExcerpt.text.before}
            <mark
              ref={excerptHighlight}
              className="rounded-sm bg-[#bad99d] text-[#142015]"
            >
              {visibleExcerpt.text.match}
            </mark>
            {visibleExcerpt.text.after}
          </code>
        </output>
      )}
      <div className="@container/buffer flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col @min-[640px]/buffer:flex-row-reverse">
          {structureOpen && (
            <FileStructureTree
              id={structureTreeId}
              editorRef={editing}
              triggerRef={structureTreeTrigger}
              readDocumentSymbols={readDocumentSymbols}
              openDefinition={(position, nameLength) => {
                const bookmarks = props.lineBookmarks;
                if (bookmarks?.jump) bookmarks.finishJump(bookmarks.jump);
                jumpToLocation(
                  { line: position.lineNumber, column: position.column },
                  nameLength,
                );
              }}
              close={closeStructure}
            />
          )}
          <MarkdownEditorLayout
            preview={
              tools.liveMarkdown && {
                ...tools.liveMarkdown,
                session: props.session,
                path,
                openMarkdownLink: props.openMarkdownLink,
              }
            }
          >
            <div
              className={`${editorHost} gc-file-host`}
              ref={host}
              aria-busy={checkingDraft || checkingBookmarks}
              onWheelCapture={markViewed}
              onPointerDownCapture={markViewed}
            />
          </MarkdownEditorLayout>
        </div>
      </div>
      {imageInsertion.panel}
      {formatting.panel}
      {authorView?.session === props.session && authorView.path === path && (
        <GitLineAuthors
          {...authorView}
          close={() => {
            flushSync(() => setAuthorView(undefined));
            editing.current?.focus();
          }}
        />
      )}
      {pastedSource && (
        <PastedComparison
          path={path}
          source={pastedSource}
          close={() => {
            flushSync(() => setPastedSource(undefined));
            editing.current?.focus();
          }}
        />
      )}
      {comparisonSource && (
        <EditorFileComparison
          session={props.session}
          path={path}
          source={comparisonSource}
          files={props.projectFiles}
          close={() => {
            flushSync(() => setComparisonSource(undefined));
            editing.current?.focus();
          }}
        />
      )}
      {markdownFormat.panel}
      {selectionHistory.panel}
      {history && (
        <FileHistory
          session={props.session}
          path={path}
          points={history.points}
          current={history.current}
          language={lang}
          apply={history.apply}
          close={() => setHistory(undefined)}
        />
      )}
      {isHelmChart && editable && helmReviewOpen && (
        <HelmChartReview
          key={JSON.stringify([props.session, path])}
          chart={path}
          session={props.session}
          blocked={dirty || waitingForDraft || busy}
          close={() => {
            setHelmReviewOpen(false);
            restoreFileActionFocus(helmReviewOpener.current);
          }}
        />
      )}
      {tools.panel}
      {documentAction &&
        documentAction.source.path === path &&
        documentAction.source.session === props.session && (
          <Suspense fallback={<output>{tr("読み込み中", "Loading")}</output>}>
            <DocumentDialog
              title={
                documentAction.kind === "listFormat"
                  ? listFormatTitle
                  : documentAction.kind === "list"
                    ? listTitle
                    : contentsTitle
              }
              source={documentAction.source}
              editing={editing}
              available={
                documentAction.kind === "contents"
                  ? editable && !busy && !mixedOrCr && !waitingForDraft
                  : listFormatAvailable
              }
              close={() => {
                flushSync(() => setDocumentAction(undefined));
                if (editing.current?.getModel() === documentAction.source.model)
                  editing.current.focus();
              }}
            />
          </Suspense>
        )}
      {markdownTable &&
        markdownTable.path === path &&
        markdownTable.session === props.session && (
          <Suspense fallback={<output>{tr("読み込み中", "Loading")}</output>}>
            <MarkdownTable
              title={markdownTableTitle}
              source={markdownTable}
              onPending={reportPendingTableInput}
              editing={editing}
              available={editable && !busy && !mixedOrCr && !waitingForDraft}
              close={() => {
                setMarkdownTable(undefined);
                requestAnimationFrame(() => editing.current?.focus());
              }}
            />
          </Suspense>
        )}
      {symbols.panel}
      {dependencyTypes.panel}
      {isPnpmLockfile && pnpmPathsOpen && (
        <PnpmPathsPanel
          editorRef={editing}
          close={() => {
            setPnpmPathsOpen(false);
            editing.current?.focus();
          }}
        />
      )}
      {isNotebook && notebookOpen && !waitingForDraft && (
        <Suspense fallback={<output>{tr("読み込み中", "Loading")}</output>}>
          <NotebookPanel
            editorRef={editing}
            dirty={dirty}
            close={() => {
              setNotebookOpen(false);
              editing.current?.focus();
            }}
          />
        </Suspense>
      )}
      {builtInStructure && codePatternOpen && !waitingForDraft && (
        <CodePatternPanel
          id={codePatternPanelId}
          editorRef={editing}
          language={lang}
          path={path}
          jump={jumpToLocation}
          close={closeCodePattern}
        />
      )}
      {jsonSchema.panel}
      {isJsonFile && jsonPathOpen && !waitingForDraft && (
        <JsonPathPanel
          editorRef={editing}
          jump={jumpToLocation}
          close={() => {
            setJsonPathOpen(false);
            editing.current?.focus();
          }}
        />
      )}
      {generatedXPath.panel}
      {xpathOpen && (
        <XPathPanel
          editorRef={editing}
          close={() => {
            setXPathOpen(false);
            editing.current?.focus();
          }}
        />
      )}
      {http.panel}
      {openApi.panel}
      {javaHttpDrafts.panel}
      {javaValueFlow.panel}
      {ktorHttpDrafts.panel}
      {javaHierarchy.panel}
      {springBeans.panel}
      {springPointcut.panel}
      {springKafka.panel}
      {javaCodePatternAvailable && javaCodePatternOpen && !waitingForDraft && (
        <JavaCodePatternPanel
          key={JSON.stringify([props.session, path])}
          id={javaCodePatternId}
          path={path}
          editorRef={editing}
          canReplace={editable && !busy && !checkingDraft && !mixedOrCr}
          close={closeJavaCodePattern}
        />
      )}
      {jpa.panel}
      {fxml.panel}
      {servlet.panel}
      {facelets.panel}
      {cdi.panel}
      {gradleCatalog.panel}
      {mavenPom.panel}
      {angularRelated.panel}
      {thymeleaf.panel}
      {jspNavigation.panel}
      {markdownUsages.panel}
      {htmlStyle.panel}
      {htmlRegistrations.panel}
      {customMedia.panel}
      {languageServer.panel}
      {languageServer.dialog}
      {bookmarkError && (
        <p role="alert" className={editorError}>
          {bookmarkError}
        </p>
      )}
      {restoreFailed && (
        <div role="alert" className={editorError}>
          {tr("復元に失敗しました。", "Restore failed.")}
        </div>
      )}
      {error && (
        <div role="alert" className={editorError}>
          {error}
        </div>
      )}
    </div>
  );
}

function replaceCheckpointText(
  pane: editor.IStandaloneCodeEditor,
  model: editor.ITextModel,
  text: string,
  original: string,
  normalized: boolean,
) {
  const { bom, ending } = checkpointTextFormat(text);
  if (
    normalized ||
    bom !== original.startsWith("\uFEFF") ||
    ending === "CR" ||
    ending === "mixed"
  ) {
    throw Error(
      tr(
        "改行コードや BOM を保ったまま取り込めません。必要な箇所を比較画面からコピーしてください。",
        "The editor can't preserve these line endings or BOM. Copy the lines you need from the comparison.",
      ),
    );
  }
  // Monaco inserts edits using the open model's line endings.
  pane.pushUndoStop();
  if (
    !pane.executeEdits("fileHistory", [
      { range: model.getFullModelRange(), text: bom ? text.slice(1) : text },
    ])
  ) {
    throw Error(
      tr("本文を取り込めませんでした。", "Couldn't replace the editor text."),
    );
  }
  pane.pushUndoStop();
}
