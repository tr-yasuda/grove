import { qualifiedJavaName } from "../java/qualifiedJavaName.ts";

export type JspReference = "include" | "bean";

export type JspAttribute = {
  name: string;
  value: string;
  start: number;
  end: number;
};

export function beanAttributeAt(attributes: JspAttribute[], cursor: number) {
  const selected = attributes.find(
    ({ start, end }) => start <= cursor && cursor < end,
  );
  if (!selected || (selected.name !== "class" && selected.name !== "type"))
    return undefined;
  const names = new Set(attributes.map(({ name }) => name));
  if (
    names.size !== attributes.length ||
    (names.has("class") && names.has("beanName")) ||
    !qualifiedJavaName.test(selected.value)
  )
    return undefined;
  return { ...selected, name: selected.name };
}
