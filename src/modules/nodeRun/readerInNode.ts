// This function is captured before the entry script runs. All values crossing
// the Inspector must be plain data: V8 formats live Error objects by reading
// their name and stack, which can execute user code.
function createReaderFactory(
  textUnits: number,
  indexedLimit: number,
  referenceLimit: number,
) {
  const types = process.getBuiltinModule("node:util")!.types;
  const {
    isProxy,
    isStringObject,
    isTypedArray,
    isNativeError,
    isSharedArrayBuffer,
    isArrayBuffer,
    isDataView,
    isMap,
    isSet,
    isDate,
    isRegExp,
  } = types;
  const bufferPrototype =
    process.getBuiltinModule("node:buffer")!.Buffer.prototype;
  const ownKeys = Reflect.ownKeys;
  const descriptor = Object.getOwnPropertyDescriptor;
  const hasOwn = Object.hasOwn;
  const isArray = Array.isArray;
  const prototypeOf = Object.getPrototypeOf;
  const setPrototype = Object.setPrototypeOf;
  const maxPrototypeDepth = 32;

  function captureGetter<T>(owner: object, key: PropertyKey) {
    return Function.prototype.call.bind(descriptor(owner, key)!.get!) as (
      value: object,
    ) => T;
  }

  const typedArrayPrototype = prototypeOf(Uint8Array.prototype);
  const typedLength = captureGetter<number>(typedArrayPrototype, "length");
  const typedName = captureGetter<string>(
    typedArrayPrototype,
    Symbol.toStringTag,
  );
  const typedBuffer = captureGetter<ArrayBufferLike>(
    typedArrayPrototype,
    "buffer",
  );
  const canGrow = descriptor(SharedArrayBuffer.prototype, "growable")?.get
    ? captureGetter<boolean>(SharedArrayBuffer.prototype, "growable")
    : () => false;
  const arrayBufferBytes = captureGetter<number>(
    ArrayBuffer.prototype,
    "byteLength",
  );
  const sharedBufferBytes = captureGetter<number>(
    SharedArrayBuffer.prototype,
    "byteLength",
  );
  const dataViewBytes = captureGetter<number>(DataView.prototype, "byteLength");
  const mapSize = captureGetter<number>(Map.prototype, "size");
  const setSize = captureGetter<number>(Set.prototype, "size");
  const dateDescription = Function.prototype.call.bind(
    Date.prototype.toString,
  ) as (value: Date) => string;
  const regexpSource = captureGetter<string>(RegExp.prototype, "source");
  const regexpFlags = [
    ["d", "hasIndices"],
    ["g", "global"],
    ["i", "ignoreCase"],
    ["m", "multiline"],
    ["s", "dotAll"],
    ["u", "unicode"],
    ["v", "unicodeSets"],
    ["y", "sticky"],
  ].flatMap(([flag, key]) =>
    descriptor(RegExp.prototype, key!)?.get
      ? [
          {
            flag: flag!,
            isEnabled: captureGetter<boolean>(RegExp.prototype, key!),
          },
        ]
      : [],
  );
  const builtinNames = [
    { matches: types.isPromise, name: "Promise" },
    { matches: types.isWeakMap, name: "WeakMap" },
    { matches: types.isWeakSet, name: "WeakSet" },
    { matches: types.isNumberObject, name: "Number" },
    { matches: types.isBooleanObject, name: "Boolean" },
    { matches: types.isBigIntObject, name: "BigInt" },
    { matches: types.isSymbolObject, name: "Symbol" },
    { matches: types.isMapIterator, name: "MapIterator" },
    { matches: types.isSetIterator, name: "SetIterator" },
    { matches: types.isGeneratorObject, name: "Generator" },
    { matches: types.isArgumentsObject, name: "Arguments" },
  ];
  const stringValue = Function.prototype.call.bind(
    String.prototype.valueOf,
  ) as (value: object) => string;
  const quote = JSON.stringify;
  const sameValue = Object.is;
  const stringify = String;
  const largestPreviewInteger = 10n ** BigInt(textUnits - 2);
  const slice = Function.prototype.call.bind(String.prototype.slice) as (
    value: string,
    start: number,
    end: number,
  ) => string;
  const References = WeakMap;
  const lookup = Function.prototype.call.bind(WeakMap.prototype.get) as (
    map: WeakMap<object, number>,
    value: object,
  ) => number | undefined;
  const remember = Function.prototype.call.bind(WeakMap.prototype.set) as (
    map: WeakMap<object, number>,
    value: object,
    reference: number,
  ) => unknown;

  function clip(value: string) {
    return value.length > textUnits
      ? slice(value, 0, textUnits - 1) + "…"
      : value;
  }

  function isBufferView(value: object) {
    // Buffer.isBuffer uses instanceof, which can run a proxy trap on a
    // prototype or call a replaced Symbol.hasInstance.
    let prototype = prototypeOf(value);
    for (let depth = 0; prototype && depth < maxPrototypeDepth; depth++) {
      if (prototype === bufferPrototype) return true;
      if (isProxy(prototype)) return false;
      prototype = prototypeOf(prototype);
    }
    return false;
  }

  function ownDataValue(object: object, key: PropertyKey): unknown {
    const property = descriptor(object, key);
    if (property && hasOwn(property, "value")) return property.value;
  }

  function constructorName(value: object) {
    let prototype = prototypeOf(value);
    for (let depth = 0; prototype && depth < maxPrototypeDepth; depth++) {
      if (isProxy(prototype)) return;
      const constructor = ownDataValue(prototype, "constructor");
      if (typeof constructor === "function" && !isProxy(constructor)) {
        const name = ownDataValue(constructor, "name");
        if (typeof name === "string" && name) return clip(name);
      }
      prototype = prototypeOf(prototype);
    }
  }

  function describeObject(value: object) {
    if (isArrayBuffer(value)) return `ArrayBuffer(${arrayBufferBytes(value)})`;
    if (isSharedArrayBuffer(value))
      return `SharedArrayBuffer(${sharedBufferBytes(value)})`;
    if (isDataView(value)) {
      try {
        return `DataView(${dataViewBytes(value)})`;
      } catch {
        // The native getter throws when the buffer was detached or shrunk.
        return "DataView(0)";
      }
    }
    if (isMap(value)) return `Map(${mapSize(value)})`;
    if (isSet(value)) return `Set(${setSize(value)})`;
    if (isDate(value)) return dateDescription(value);
    if (isRegExp(value)) {
      let flags = "";
      for (let index = 0; index < regexpFlags.length; index++) {
        const { flag, isEnabled } = regexpFlags[index]!;
        if (isEnabled(value)) flags += flag;
      }
      return clip(`/${regexpSource(value)}/${flags}`);
    }
    for (let index = 0; index < builtinNames.length; index++) {
      const { matches, name } = builtinNames[index]!;
      if (matches(value)) return name;
    }
    return (
      constructorName(value) ?? (isNativeError(value) ? "Error" : "Object")
    );
  }

  function indexed(value: object) {
    // These records are read after the target can modify Object.prototype.
    if (isArray(value))
      return {
        __proto__: null,
        type: "Array",
        length: value.length,
        growable: false,
      };
    if (isTypedArray(value)) {
      const buffer = typedBuffer(value);
      const name = typedName(value);
      return {
        __proto__: null,
        type: name === "Uint8Array" && isBufferView(value) ? "Buffer" : name,
        length: typedLength(value),
        growable: isSharedArrayBuffer(buffer) && canGrow(buffer),
      };
    }
    if (isStringObject(value))
      return {
        __proto__: null,
        type: "String",
        length: stringValue(value).length,
        growable: false,
      };
  }

  return function createReader() {
    const references = new References<object, number>();
    const objects: object[] = setPrototype([], null);

    function summarize(value: unknown) {
      if (typeof value === "string") return { value: clip(quote(clip(value))) };
      if (typeof value === "bigint") {
        const label =
          value >= largestPreviewInteger || value <= -largestPreviewInteger
            ? "BigInt(…)"
            : `${value}n`;
        return { value: label };
      }
      if (isProxy(value)) return { value: "Proxy", unavailable: "proxy" };
      if (typeof value === "function") return { value: "Function" };
      if (value === null || typeof value !== "object")
        return {
          value: sameValue(value, -0) ? "-0" : clip(stringify(value)),
        };

      const collection = indexed(value);
      const label = collection
        ? `${collection.type}(${collection.length})`
        : describeObject(value);
      if (collection?.growable)
        return { value: label, unavailable: "growableBuffer" };
      if (collection && collection.length > indexedLimit)
        return { value: label, unavailable: "indexedLimit" };
      let reference = lookup(references, value);
      if (reference === undefined) {
        if (objects.length >= referenceLimit)
          return {
            value: label,
            unavailable: "referenceLimit",
          };
        reference = objects.length;
        objects[reference] = value;
        remember(references, value, reference);
      }
      return { value: label, reference };
    }

    function describeProperty(
      object: object,
      key: PropertyKey,
      readScope: boolean,
    ) {
      const name = clip(stringify(key));
      // On Node 20 even reading this descriptor can format a lazy stack and
      // call Error.prepareStackTrace. Inspector scopes hold bindings rather
      // than lazy stacks, so a variable named stack can still be read.
      if (!readScope && key === "stack")
        return { __proto__: null, name, value: "—", unavailable: "lazyStack" };
      try {
        const property = descriptor(object, key);
        if (!property) return;
        return hasOwn(property, "value")
          ? { __proto__: null, name, ...summarize(property.value) }
          : { __proto__: null, name, value: "—", unavailable: "accessor" };
      } catch {
        return { __proto__: null, name, value: "—", unavailable: "unreadable" };
      }
    }

    return function readValues(
      scope: object | null,
      reference: number,
      limit: number,
    ) {
      try {
        const object = scope ?? objects[reference];
        if (!object || isProxy(object))
          return { __proto__: null, properties: [], truncated: false };
        const collection = indexed(object);
        if (collection && collection.length > indexedLimit)
          return {
            __proto__: null,
            properties: [],
            truncated: false,
            unavailable: "indexedLimit",
          };
        const keys = ownKeys(object);
        const properties: object[] = setPrototype([], null);
        for (let index = 0; index < keys.length && index < limit; index++) {
          const property = describeProperty(
            object,
            keys[index]!,
            scope !== null,
          );
          if (property) properties[properties.length] = property;
        }
        return { __proto__: null, properties, truncated: keys.length > limit };
      } catch {
        return {
          __proto__: null,
          properties: [],
          truncated: false,
          unavailable: "readFailed",
        };
      }
    };
  };
}

export const MAX_NODE_VALUE_TEXT_UNITS = 280;
// The Inspector helper enumerates own keys. Larger indexed values can already
// consume excessive memory for the keys even when only a few rows are shown.
const MAX_INDEXED_ENTRIES = 1_024;
const MAX_REFERENCES_PER_PAUSE = 4_096;

export const createNodeReaderExpression = `(${createReaderFactory.toString()})(${MAX_NODE_VALUE_TEXT_UNITS}, ${MAX_INDEXED_ENTRIES}, ${MAX_REFERENCES_PER_PAUSE})`;
