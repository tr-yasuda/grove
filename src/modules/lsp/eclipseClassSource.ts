import { isAscii } from "node:buffer";

function modifiedUtf8(bytes: Buffer) {
  if (isAscii(bytes) && !bytes.includes(0)) return bytes.toString("ascii");
  const utf16 = Buffer.allocUnsafe(bytes.length * 2);
  let offset = 0;
  let written = 0;
  function continuation() {
    const byte = bytes.readUInt8(offset++);
    if ((byte & 0xc0) !== 0x80) throw RangeError("Invalid modified UTF-8");
    return byte & 0x3f;
  }
  // JVMS §4.4.7 encodes UTF-16 code units, including each half of a surrogate
  // pair, directly and represents NUL using two bytes.
  while (offset < bytes.length) {
    const first = bytes.readUInt8(offset++);
    let unit: number;
    if (first > 0 && first < 0x80) unit = first;
    else if (first >= 0xc0 && first <= 0xdf) {
      unit = ((first & 0x1f) << 6) | continuation();
      if (unit !== 0 && unit < 0x80) throw RangeError("Invalid modified UTF-8");
    } else if (first >= 0xe0 && first <= 0xef) {
      unit = ((first & 0x0f) << 12) | (continuation() << 6) | continuation();
      if (unit < 0x800) throw RangeError("Invalid modified UTF-8");
    } else throw RangeError("Invalid modified UTF-8");
    written = utf16.writeUInt16LE(unit, written);
  }
  return utf16.toString("utf16le", 0, written);
}

export function eclipseClassSource(bytes: Buffer) {
  let offset = 0;
  function take(size: number) {
    const start = offset;
    offset += size;
    if (offset > bytes.length) throw RangeError("Truncated class file");
    return start;
  }
  const readU2 = () => bytes.readUInt16BE(take(2));
  const readU4 = () => bytes.readUInt32BE(take(4));
  const strings = new Map<number, string>();
  const classes = new Map<number, number>();

  function stringAt(index: number) {
    const value = strings.get(index);
    if (value === undefined) throw RangeError("Invalid class string index");
    return value;
  }
  function classNameAt(index: number) {
    return stringAt(classes.get(index) ?? 0);
  }
  function attributes(inClass: boolean) {
    let sourceFile: string | undefined;
    const count = readU2();
    for (let index = 0; index < count; index++) {
      const name = stringAt(readU2());
      const length = readU4();
      const start = take(length);
      if (inClass && name === "SourceFile") {
        if (sourceFile !== undefined || length !== 2)
          throw RangeError("Invalid SourceFile attribute");
        sourceFile = stringAt(bytes.readUInt16BE(start));
      }
    }
    return sourceFile;
  }
  function members() {
    const count = readU2();
    for (let index = 0; index < count; index++) {
      take(2); // access_flags
      stringAt(readU2()); // name_index
      stringAt(readU2()); // descriptor_index
      attributes(false);
    }
  }

  try {
    if (readU4() !== 0xcafebabe) return;
    const minor = readU2();
    const major = readU2();
    if (major < 45 || (major >= 56 && minor !== 0 && minor !== 65535)) return;
    const poolCount = readU2();
    // JVMS §4.4 defines these tag sizes. Class and UTF-8 entries supply both
    // this_class and the class-level SourceFile attribute.
    for (let index = 1; index < poolCount; index++) {
      switch (bytes.readUInt8(take(1))) {
        case 1: {
          const length = readU2();
          const start = take(length);
          strings.set(index, modifiedUtf8(bytes.subarray(start, offset)));
          break;
        }
        case 7:
          classes.set(index, readU2());
          break;
        case 3:
        case 4:
        case 9:
        case 10:
        case 11:
        case 12:
        case 17:
        case 18:
          take(4);
          break;
        case 5:
        case 6:
          if (++index >= poolCount) return;
          take(8);
          break;
        case 8:
        case 16:
        case 19:
        case 20:
          take(2);
          break;
        case 15:
          take(3);
          break;
        default:
          return;
      }
    }
    const flags = readU2();
    const internalName = classNameAt(readU2());
    const parent = readU2();
    if (parent) classNameAt(parent);
    else if (!(flags & 0x8000) && internalName !== "java/lang/Object") return;
    const interfaceCount = readU2();
    for (let index = 0; index < interfaceCount; index++) classNameAt(readU2());
    members(); // fields
    members(); // methods
    const sourceFile = attributes(true);
    if (
      offset !== bytes.length ||
      !sourceFile?.endsWith(".java") ||
      sourceFile.includes("/") ||
      sourceFile.includes("\\") ||
      sourceFile.includes("\0")
    )
      return;
    return { internalName, sourceFile };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return;
  }
}
