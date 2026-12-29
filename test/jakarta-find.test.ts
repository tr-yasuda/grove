import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi, type TestContext } from "vitest";
import { dispatchDesktopRequest } from "../src/platform/desktopRequests.ts";
import { Service } from "../src/service.ts";
import { testGitIdentity } from "./fixtures/gitIdentity.ts";
import {
  enumeratedInvoice,
  invoiceCustomer,
  namedQueryRepository,
  relatedInvoice,
} from "./fixtures/jakartaFindCoexistence.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const repoPath = "billing/src/main/java/shop/InvoiceRepository.java";
const fieldPath = "billing/src/main/java/shop/Invoice.java";
const repository = `package shop;
import jakarta.data.repository.By;
import jakarta.data.repository.Find;
import jakarta.data.repository.Repository;
@Repository
public interface InvoiceRepository {
  @Find Invoice lookup(@By("invoiceNumber") String number);
}
`;
const entity = `package shop;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
@Entity public class Invoice {
  @Id private Long id;
  @Column(name = "invoice_no")
  private String invoiceNumber;
}
`;

async function project(context: TestContext) {
  const scratch = await mkdtemp(join(tmpdir(), "grove-jakarta-find-"));
  const original = join(scratch, "repo");
  vi.stubEnv("ADE_WORKTREES", join(scratch, "trees"));
  const service = new Service(join(scratch, "sessions.sqlite"), () => {});
  context.onTestFinished(async () => {
    await service.shutdown();
    service.store.db.close();
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });
  for (const [path, content] of [
    [repoPath, repository],
    [fieldPath, entity],
  ]) {
    await mkdir(dirname(join(original, path)), { recursive: true });
    await writeFile(join(original, path), content);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: original });
  git("init", "-q");
  git("add", ".");
  git(...testGitIdentity, "commit", "-qm", "Initial");
  const session = await service.create(original, "Jakarta Data");
  const handlers: Parameters<typeof dispatchDesktopRequest>[0] = {
    ...service.api,
    choose: async () => undefined,
    terminal: async () => {},
    input: () => {},
    terminalDrained: () => {},
    flushDraftStorage: () => {},
    reloadRenderer: async () => {},
    setDialogLanguage: () => {},
    pluginCatalog: async () => "",
  };
  return {
    session,
    search: (source = repository, path = repoPath) =>
      service.api.searchJakartaFindFields(session.id, randomUUID(), {
        path,
        source,
      }),
    invoke: (operation: string, ...args: unknown[]) =>
      dispatchDesktopRequest(handlers, operation, args),
  };
}

it.skipIf(!jdkCompilerAvailable())(
  "@Find の任意のメソッド名と @By の Java 属性名を照合し、IPC から宣言行を開く",
  async (context) => {
    const { session, search, invoke } = await project(context);
    const result = await search();
    expect(result.kind).toBe("jakartaFind");
    if (result.kind !== "jakartaFind") throw Error(result.kind);
    expect(result.matches).toEqual([
      {
        method: "lookup",
        methodLine: 7,
        parameter: "number",
        mappedBy: "by",
        field: "invoiceNumber",
        path: fieldPath,
        line: 8,
        version: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    ]);
    expect(
      await invoke("searchJakartaFindFields", session.id, randomUUID(), {
        path: repoPath,
        source: repository,
      }),
    ).toEqual(result);
    const { path, line, version } = result.matches[0];
    expect(
      await invoke("readWorktreeLocation", {
        session: session.id,
        path,
        line,
        version,
        javaSnapshot: result.snapshot,
      }),
    ).toEqual({ content: entity });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "標準の Optional の型引数を解決し、明示した属性と引数名による候補を区別する",
  async (context) => {
    const { search } = await project(context);
    const source = repository.replace(
      "  @Find Invoice lookup",
      `  @Find java.util.Optional<Invoice> optional(String invoiceNumber);
  @Find Invoice lookup`,
    );
    const result = await search(source);
    expect(result.kind).toBe("jakartaFind");
    if (result.kind !== "jakartaFind") throw Error(result.kind);
    expect(
      result.matches.map(({ method, parameter, mappedBy, field }) => [
        method,
        parameter,
        mappedBy,
        field,
      ]),
    ).toEqual([
      ["optional", "invoiceNumber", "parameterName", "invoiceNumber"],
      ["lookup", "number", "by", "invoiceNumber"],
    ]);
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "フィールドアクセスを確認できる同一モジュールの Java 宣言だけを候補にする",
  async (context) => {
    const { session, search } = await project(context);
    await writeFile(
      join(session.cwd, fieldPath),
      `package shop;
import jakarta.persistence.*;
@Entity @Access(AccessType.FIELD) class Invoice {
  @Id private Long id;
  @Column(name = "invoice_no") private String invoiceNumber;
  @Transient private String annotatedTemporary;
  transient String temporary;
  static String global;
  private String first,
      next;
}
@Entity class Mixed {
  @Id private Long id;
  private String invoiceNumber;
  @Column public String getInvoiceNumber() { return invoiceNumber; }
}
@Entity @Access(AccessType.PROPERTY) class PropertyAccess {
  @Id public Long getId() { return null; }
  public String getInvoiceNumber() { return invoiceNumber; }
  private String invoiceNumber;
}
@Entity @Access(AccessType.FIELD) class Overridden {
  @Id private Long id;
  @Access(AccessType.PROPERTY) public String getInvoiceNumber() { return invoiceNumber; }
  private String invoiceNumber;
}
class Base { private String invoiceNumber; }
@Entity class Inherited extends Base {
  @Id private Long id;
  private String invoiceNumber;
}
class NotEntity { private String invoiceNumber; }
`,
    );
    const result = await search(`package shop;
import jakarta.data.repository.*;
@Repository interface InvoiceRepository {
  @Find Invoice valid(@By("invoiceNumber") String invoice);
  @Find Invoice multiDeclarator(String next);
  @Find Invoice columnName(@By("invoice_no") String invoiceNumber);
  @Find Invoice mismatch(Integer invoiceNumber);
  @Find Invoice transientModifier(String temporary);
  @Find Invoice transientAnnotation(String annotatedTemporary);
  @Find Invoice staticField(String global);
  @Find Mixed mixed(String invoiceNumber);
  @Find PropertyAccess property(String invoiceNumber);
  @Find Overridden propertyOverride(String invoiceNumber);
  @Find Inherited inherited(String invoiceNumber);
  @Find NotEntity nonJpa(String invoiceNumber);
}
`);
    expect(result.kind).toBe("jakartaFind");
    if (result.kind !== "jakartaFind") throw Error(result.kind);
    expect(
      result.matches.map(({ method, field, line }) => [method, field, line]),
    ).toEqual([
      ["valid", "invoiceNumber", 5],
      ["multiDeclarator", "next", 10],
    ]);
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "別モジュールや無関係な外部参照を除き、同じ完全修飾名が増えたら保存済みの行への移動も拒否する",
  async (context) => {
    const { session, search, invoke } = await project(context);
    const outside = join(
      session.cwd,
      "payment/src/main/java/shop/Invoice.java",
    );
    await mkdir(dirname(outside), { recursive: true });
    await writeFile(outside, entity);
    await writeFile(
      join(session.cwd, "billing/src/main/java/shop/UsesOtherLibrary.java"),
      `package shop;
import other.api.ExternalType;
class UsesOtherLibrary { ExternalType value; }
`,
    );
    const source = repository
      .replace(
        "import jakarta.data.repository.By;",
        "import jakarta.data.repository.*;",
      )
      .replace(
        "@Repository\npublic interface InvoiceRepository {",
        '@Repository(dataStore = "billing")\npublic interface InvoiceRepository extends BasicRepository<Invoice, Long> {',
      );
    await writeFile(join(session.cwd, repoPath), source);
    const first = await search(source);
    expect(first.kind).toBe("jakartaFind");
    if (first.kind !== "jakartaFind") throw Error(first.kind);
    expect(first.matches).toEqual([
      expect.objectContaining({ path: fieldPath, line: 8 }),
    ]);
    const { path, line, version } = first.matches[0];
    const open = () =>
      invoke("readWorktreeLocation", {
        session: session.id,
        path,
        line,
        version,
        javaSnapshot: first.snapshot,
      });
    await expect(open()).resolves.toEqual({ content: entity });
    const duplicate = join(
      session.cwd,
      "billing/src/main/java/dup/Invoice.java",
    );
    await mkdir(dirname(duplicate));
    await writeFile(duplicate, entity);
    await expect(open()).resolves.toBeUndefined();
    await expect(search(source)).resolves.toEqual({ kind: "unresolved" });
    await rm(duplicate);
    await writeFile(
      join(session.cwd, fieldPath),
      "// external edit\n" + entity,
    );
    await expect(open()).resolves.toBeUndefined();
    const refreshed = await search(source);
    expect(refreshed).toMatchObject({
      kind: "jakartaFind",
      matches: [expect.objectContaining({ path: fieldPath, line: 9 })],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "同名の独自 Optional や注釈、未解決の引数型に Java 宣言へのリンクを付けない",
  async (context) => {
    const { search } = await project(context);
    const result = await search(`package shop;
import jakarta.data.repository.*;
@interface By { String value(); }
class Optional<T> {}
@Repository interface InvoiceRepository {
  @jakarta.data.repository.Find Optional<Invoice> custom(String invoiceNumber);
  @jakarta.data.repository.Find Invoice fakeBy(@By("invoiceNumber") String alias);
  @Find Invoice fakeFind(String invoiceNumber);
  @jakarta.data.repository.Find Invoice unknown(ExternalType invoiceNumber);
  @jakarta.data.repository.Find Invoice verified(@jakarta.data.repository.By("invoiceNumber") String alias);
}
@interface Find {}
`);
    expect(result.kind).toBe("jakartaFind");
    if (result.kind !== "jakartaFind") throw Error(result.kind);
    expect(
      result.matches.map(({ method, mappedBy, field }) => [
        method,
        mappedBy,
        field,
      ]),
    ).toEqual([["verified", "by", "invoiceNumber"]]);
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "テーブル名と列のオプションがあっても Java 属性名を使う",
  async (context) => {
    const { session, search } = await project(context);
    await writeFile(
      join(session.cwd, fieldPath),
      `package shop;
import jakarta.persistence.*;
@Entity @Table(name = "invoices")
class Invoice {
  @Id @GeneratedValue(strategy = GenerationType.IDENTITY) private Long id;
  @Column(name = "invoice_no", nullable = false, unique = true, length = 32) private String invoiceNumber;
}
`,
    );
    await expect(search()).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [expect.objectContaining({ field: "invoiceNumber", line: 6 })],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "同じモジュールを特定できない場合や、ファイルの上限・構文エラーを区別する",
  async (context) => {
    const { session, search } = await project(context);
    await expect(
      search(repository, "src/test/java/shop/InvoiceRepository.java"),
    ).resolves.toEqual({
      kind: "jakartaFindOutsideRoot",
    });
    await expect(
      search(repository, "missing/src/main/java/shop/InvoiceRepository.java"),
    ).resolves.toEqual({
      kind: "projectMissingDirectory",
    });
    await expect(search("日".repeat(175_000))).resolves.toEqual({
      kind: "tooLarge",
    });
    await expect(
      search(repository.slice(0, repository.lastIndexOf("}"))),
    ).resolves.toEqual({ kind: "syntax" });
    await writeFile(join(session.cwd, fieldPath), "日".repeat(175_000));
    await expect(search()).resolves.toEqual({ kind: "jakartaFindIncomplete" });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "複合属性の区切りと大文字小文字だけが違う属性から単一フィールドを推測しない",
  async (context) => {
    const { session, search } = await project(context);
    await writeFile(
      join(session.cwd, fieldPath),
      `package shop;
import jakarta.persistence.*;
@Entity class Invoice {
  @Id private Long id;
  private String invoice_number;
  private String invoiceNumber;
  private String InvoiceNumber;
  private String reference;
}
`,
    );
    const result = await search(`package shop;
import jakarta.data.repository.*;
@Repository interface InvoiceRepository {
  @Find Invoice compound(@By("invoice_number") String number);
  @Find Invoice ambiguous(String invoiceNumber);
  @Find Invoice clear(String reference);
}
`);
    expect(result).toMatchObject({
      kind: "jakartaFind",
      matches: [
        expect.objectContaining({
          method: "clear",
          field: "reference",
          line: 8,
        }),
      ],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "512 件を超えた @Find の候補を途中まで表示しない",
  async (context) => {
    const { search } = await project(context);
    const methods = Array.from(
      { length: 513 },
      (_, index) => `  @Find Invoice lookup${index}(String invoiceNumber);`,
    );
    const result = await search(
      repository.replace(
        '  @Find Invoice lookup(@By("invoiceNumber") String number);',
        methods.join("\n"),
      ),
    );
    expect(result).toEqual({ kind: "jakartaFindTooMany" });
  },
  20_000,
);

it("Java ファイルが 1,024 件を超えるモジュールから候補を返さない", async (context) => {
  const { session, search } = await project(context);
  const root = dirname(join(session.cwd, fieldPath));
  for (let index = 0; index < 1_023; index++) {
    await writeFile(join(root, `Other${index}.java`), "// fixture\n");
  }
  await expect(search()).resolves.toEqual({ kind: "jakartaFindTooLarge" });
});

it.skipIf(!jdkCompilerAvailable())(
  "別の永続フィールドに @ManyToOne を明示インポートしても @Find から宣言を開ける",
  async (context) => {
    const { session, search } = await project(context);
    await writeFile(join(session.cwd, fieldPath), relatedInvoice);
    await writeFile(
      join(dirname(join(session.cwd, fieldPath)), "Customer.java"),
      invoiceCustomer,
    );
    await expect(search()).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [
        expect.objectContaining({
          method: "lookup",
          field: "invoiceNumber",
          line: 14,
        }),
      ],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "同じリポジトリーの @Query を解析対象に加えず、別の @Find の宣言を開ける",
  async (context) => {
    const { search } = await project(context);
    const source = namedQueryRepository.replace(
      '  @Query("where invoiceNumber = :number")',
      `  @Find @Query("where invoiceNumber = :invoiceNumber")
  Invoice conflicting(String invoiceNumber);
  @Query("where invoiceNumber = :number")`,
    );
    await expect(search(source)).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [
        expect.objectContaining({
          method: "lookup",
          field: "invoiceNumber",
          line: 8,
        }),
      ],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "未解決の wildcard import と同じ単純名を持ちうるエンティティを推測しない",
  async (context) => {
    const { session, search } = await project(context);
    const known = join(session.cwd, "billing/src/main/java/known");
    await mkdir(known);
    await writeFile(
      join(known, "Invoice.java"),
      entity.replace("package shop;", "package known;"),
    );
    await rm(join(session.cwd, fieldPath));
    const source = repository.replace(
      "package shop;",
      "package shop;\nimport known.*;",
    );
    await expect(search(source)).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [
        expect.objectContaining({
          path: "billing/src/main/java/known/Invoice.java",
        }),
      ],
    });
    await expect(
      search(
        source.replace("import known.*;", "import missing.*;\nimport known.*;"),
      ),
    ).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "別のフィールドの @Enumerated や別のメソッドの外部型を解決できなくても @Find の候補を得る",
  async (context) => {
    const { session, search } = await project(context);
    await writeFile(join(session.cwd, fieldPath), enumeratedInvoice);
    await writeFile(
      join(dirname(join(session.cwd, fieldPath)), "Customer.java"),
      invoiceCustomer,
    );
    const source = namedQueryRepository
      .replace("package shop;", "package shop;\nimport external.ReadModel;")
      .replace(
        "  @Find Invoice lookup",
        "  ReadModel findView();\n  @Find Invoice lookup",
      );
    await expect(search(source)).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [
        expect.objectContaining({
          method: "lookup",
          field: "invoiceNumber",
          line: 18,
        }),
      ],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "未解決の明示 import が検索対象の型名と衝突すると同じパッケージの型へ移動しない",
  async (context) => {
    const { session, search } = await project(context);
    const conflicting = repository
      .replace("package shop;", "package shop;\nimport external.Invoice;")
      .replace(
        "  @Find Invoice lookup",
        `  @Find shop.Invoice exact(String invoiceNumber);
  @Find Invoice lookup`,
      );
    await expect(search(conflicting)).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [
        expect.objectContaining({ method: "exact", field: "invoiceNumber" }),
      ],
    });
    await writeFile(
      join(session.cwd, fieldPath),
      entity.replace("package shop;", "package shop;\nimport external.String;"),
    );
    await expect(search()).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [],
    });
  },
  20_000,
);

it.skipIf(!jdkCompilerAvailable())(
  "同じファイルの @By 定数参照を除き、名前付きの文字列リテラルから宣言を特定する",
  async (context) => {
    const { search } = await project(context);
    const source = repository.replace(
      '  @Find Invoice lookup(@By("invoiceNumber") String number);',
      `  String FIELD = "invoiceNumber";
  @Find Invoice constant(@By(FIELD) String invoiceNumber);
  @Find Invoice literal(@By(value = "invoiceNumber") String number);`,
    );
    await expect(search(source)).resolves.toMatchObject({
      kind: "jakartaFind",
      matches: [
        expect.objectContaining({
          method: "literal",
          parameter: "number",
          mappedBy: "by",
          field: "invoiceNumber",
          line: 8,
        }),
      ],
    });
  },
  20_000,
);
