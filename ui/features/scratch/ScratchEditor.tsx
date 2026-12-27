import { editor, languages } from "monaco-editor/editor/editor.api.js";
import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { tr } from "../../shared/ja.ts";
import { reviewLanguage } from "../editor/languages.ts";
import { options } from "../editor/monaco.ts";

export const defaultScratchLanguage = "plaintext";

export const scratchLanguages = [
  { id: defaultScratchLanguage, label: tr("プレーンテキスト", "Plain text") },
  ...languages
    .getLanguages()
    .filter(
      ({ id }) => id !== defaultScratchLanguage && !id.startsWith("grove-"),
    )
    .map(({ id, aliases }) => ({ id, label: aliases?.[0] ?? id }))
    .sort((a, b) => a.label.localeCompare(b.label)),
];

export function ScratchEditor({
  body,
  language,
  readOnly,
  onChange,
  onCompositionChange,
}: {
  body: string;
  language: string;
  readOnly: boolean;
  onCompositionChange: (active: boolean) => void;
  onChange: (body: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const initialBody = useRef(body);
  const modelRef = useRef<editor.ITextModel>(null);
  const paneRef = useRef<editor.IStandaloneCodeEditor>(null);
  const changed = useEffectEvent(onChange);
  const composition = useEffectEvent(onCompositionChange);
  useLayoutEffect(() => {
    if (!host.current) return;
    const model = editor.createModel(
      initialBody.current,
      defaultScratchLanguage,
    );
    modelRef.current = model;
    const pane = editor.create(host.current, {
      ...options,
      model,
      wordWrap: "on",
      ariaLabel: tr("スクラッチの本文", "Scratch note body"),
    });
    paneRef.current = pane;
    const compositionStart = pane.onDidCompositionStart(() =>
      composition(true),
    );
    const compositionEnd = pane.onDidCompositionEnd(() => composition(false));
    const compositionBlur = pane.onDidBlurEditorText(() => composition(false));
    const subscription = model.onDidChangeContent(() =>
      changed(model.getValue()),
    );
    return () => {
      subscription.dispose();
      compositionStart.dispose();
      compositionEnd.dispose();
      compositionBlur.dispose();
      pane.dispose();
      paneRef.current = null;
      model.dispose();
      modelRef.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    paneRef.current?.updateOptions({ readOnly });
  }, [readOnly]);
  useLayoutEffect(() => {
    if (!modelRef.current) return;
    const known = scratchLanguages.some(({ id }) => id === language);
    const mode = known ? language : defaultScratchLanguage;
    editor.setModelLanguage(
      modelRef.current,
      mode === "json" ? mode : reviewLanguage(mode),
    );
  }, [language]);
  return (
    <div
      ref={host}
      data-scratch-editor
      className="h-[clamp(12rem,44vh,31rem)] min-w-0 rounded border border-grove-line"
    />
  );
}
