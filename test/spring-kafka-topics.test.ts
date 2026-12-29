import { describe, expect, test } from "vitest";
import { parseSpringKafkaSources } from "../src/modules/java/springKafkaParser.ts";
import { jdkCompilerAvailable } from "./fixtures/jdkCompiler.ts";

const TEMPLATE = "org.springframework.kafka.core.KafkaTemplate";
const LISTENER = "org.springframework.kafka.annotation.KafkaListener";
const imports = `import ${TEMPLATE};\nimport ${LISTENER};\n`;

function source(fileName: string, content: string) {
  return { fileName, content };
}

async function inspect(...sources: ReturnType<typeof source>[]) {
  const result = await parseSpringKafkaSources(
    sources,
    new AbortController().signal,
  );
  expect(result.kind).toBe("occurrences");
  if (result.kind !== "occurrences")
    throw Error("Kafka ソースを調べられませんでした。");
  return result.occurrences.map(
    ({ direction, topic, line, column, sourceIndex }) => [
      sources[sourceIndex].fileName,
      direction,
      topic ?? null,
      line,
      column,
    ],
  );
}

describe.skipIf(!jdkCompilerAvailable())("JDK の Kafka トピック解析", () => {
  test("公開 send オーバーロードと topics の文字列を照合する", async () => {
    const rows = await inspect(
      source(
        "Publisher.java",
        imports +
          `class Publisher {
  void publish(KafkaTemplate<String, String> target) {
    target.send("one", "value");
    target.send("two", "key", "value");
    target.send("three", 1, "key", "value");
    target.send("four", 1, 3L, "key", "value");
  }
}
`,
      ),
      source(
        "Receiver.java",
        imports +
          `@KafkaListener(topics = "one", groupId = "another", containerFactory = "anotherBroker")
class Receiver {
  @KafkaListener(topics = {"two", "three"}, id = "receiver")
  void accept(String event) {}
  @KafkaListener(topics = "four")
  void more(String event) {}
}
`,
      ),
    );
    expect(rows).toEqual([
      ["Publisher.java", "send", "one", 5, 17],
      ["Publisher.java", "send", "two", 6, 17],
      ["Publisher.java", "send", "three", 7, 17],
      ["Publisher.java", "send", "four", 8, 17],
      ["Receiver.java", "receive", "one", 3, 25],
      ["Receiver.java", "receive", "two", 5, 28],
      ["Receiver.java", "receive", "three", 5, 35],
      ["Receiver.java", "receive", "four", 7, 27],
    ]);
  });

  test("別の型の呼び出し、継承先の override と overload、同名の注釈を採用しない", async () => {
    const rows = await inspect(
      source(
        "Local.java",
        imports +
          `class Local {
  @interface KafkaListener { String[] topics(); }
  @KafkaListener(topics = "fake") void ignore() {}
  @${LISTENER}(topics = "real") void accept() {}
  static class Fake { void send(String topic, String payload) {} }
  static class Extended extends ${TEMPLATE}<String, String> {
    Extended(org.springframework.kafka.core.ProducerFactory<String, String> factory) { super(factory); }
    @Override public java.util.concurrent.CompletableFuture<org.springframework.kafka.support.SendResult<String, String>>
        send(String topic, String payload) { return null; }
    public void send(String ignored, CharSequence payload) {}
  }
  static class Inherited extends ${TEMPLATE}<String, String> {
    Inherited(org.springframework.kafka.core.ProducerFactory<String, String> factory) { super(factory); }
  }
  void publish(Fake fake, Extended extended, Inherited inherited, ${TEMPLATE}<String, Integer> numbers) {
    fake.send("fake", "value");
    extended.send("override", "value");
    extended.send("overload", (CharSequence) "value");
    inherited.send("real", "value");
    numbers.send("wrong", "value");
    {
      Fake numbersShadow = fake;
      numbersShadow.send("shadow", "value");
    }
  }
}
`,
      ),
    );
    expect(rows.map(([file, role, topic]) => [file, role, topic])).toEqual([
      ["Local.java", "receive", "real"],
      ["Local.java", "send", "real"],
    ]);
  });

  test("Spring Kafka 4.1 以降の ackMode と EventListener に対する独自 send を区別する", async () => {
    const rows = await inspect(
      source(
        "CurrentApi.java",
        imports +
          `import java.util.EventListener;
class CurrentApi {
  static class Custom extends KafkaTemplate<String, Object> {
    Custom(org.springframework.kafka.core.ProducerFactory<String, Object> factory) { super(factory); }
    void send(String topic, EventListener listener) {}
    void send(String topic, org.springframework.kafka.core.KafkaOperations<String, Object> operations) {}
  }
  void publish(Custom custom, KafkaTemplate<String, Object> template) {
    custom.send("custom-listener", (EventListener) custom);
    custom.send("custom-operations", (org.springframework.kafka.core.KafkaOperations<String, Object>) custom);
    template.send("orders", custom);
  }
  @KafkaListener(topics = "orders", ackMode = "MANUAL") void receive() {}
}
`,
      ),
      source(
        "EventOverload.java",
        imports +
          `import java.util.EventListener;
class EventOverload extends KafkaTemplate<String, Object> {
  EventOverload(org.springframework.kafka.core.ProducerFactory<String, Object> factory) { super(factory); }
  void send(String topic, EventListener listener) {}
  void publish() { send("custom-implicit", this); }
}
`,
      ),
    );
    expect(rows.map(([, role, topic]) => [role, topic])).toEqual([
      ["send", "orders"],
      ["receive", "orders"],
    ]);
  });

  test("同じ完全修飾名の作業ツリーの型は Spring API として扱わない", async () => {
    const rows = await inspect(
      source(
        "KafkaListener.java",
        `package org.springframework.kafka.annotation;
public @interface KafkaListener { String[] topics(); }`,
      ),
      source(
        "KafkaTemplate.java",
        `package org.springframework.kafka.core;
public class KafkaTemplate<K, V> { public void send(String topic, V value) {} }`,
      ),
      source(
        "Local.java",
        imports +
          `class Local {
  @KafkaListener(topics = "fake") void receive() {}
  void publish(KafkaTemplate<String, String> target) {
    target.send("fake", "payload");
  }
}`,
      ),
    );
    expect(rows).toEqual([]);
  });

  test("定数、動的値、SpEL と正規表現からトピック名を推測しない", async () => {
    const rows = await inspect(
      source(
        "RuntimeTopics.java",
        imports +
          `class RuntimeTopics {
  static final String CONSTANT = "one";
  void send(KafkaTemplate<String, String> target, String topic) {
    target.send(topic, "value");
    target.send(CONSTANT, "value");
    target.send("one", missingValue());
    target.send("one" + ".more", "value");
    target.send("one", "value");
    target.sendDefault("one");
  }
  @KafkaListener(topicPattern = "one.*") void regex() {}
  @KafkaListener(topics = {"one", "\${event.topic:one}", "#{bean.topic}", CONSTANT, "one" + ".more"}) void receive() {}
  @KafkaListener(topics = "one", topicPattern = "one.*") void mixed() {}
}
`,
      ),
    );
    expect(rows.map(([, role, topic]) => [role, topic])).toEqual([
      ["send", null],
      ["send", null],
      ["send", null],
      ["send", "one"],
      ["receive", null],
      ["receive", "one"],
      ["receive", null],
      ["receive", null],
      ["receive", null],
      ["receive", null],
      ["receive", null],
    ]);
  });

  test("曖昧な Spring 記号と別ファイルのパッケージ名の隠蔽を候補にしない", async () => {
    const rows = await inspect(
      source(
        "org.java",
        `package sample;
class org {
  static class springframework {
    static class kafka {
      static class annotation { @interface KafkaListener { String[] topics(); } }
      static class core { static class KafkaTemplate<K,V> { void send(String topic,V value) {} } }
    }
  }
}
`,
      ),
      source(
        "Shadowed.java",
        `package sample;
class Shadowed {
  @${LISTENER}(topics = "fake") void receive() {}
  void publish(${TEMPLATE}<String, String> template) {
    template.send("fake", "payload");
  }
}
`,
      ),
      source(
        "FakeListener.java",
        `package ambiguous;
public @interface FakeListener { public @interface KafkaListener { String[] topics(); } }
`,
      ),
      source(
        "Ambiguous.java",
        `import ambiguous.FakeListener.*;
import org.springframework.kafka.annotation.*;
class Ambiguous {
  @KafkaListener(topics = "fake") void receive() {}
}
`,
      ),
    );
    expect(rows).toEqual([]);
  });

  test("解決できない親型に Kafka の名前やメソッドがある可能性を残す", async () => {
    const rows = await inspect(
      source(
        "UnknownHierarchy.java",
        imports +
          `class UnknownHierarchy extends MissingParent {
  @KafkaListener(topics = "unknown") void receive() {}
  class Inside {
    void publish(KafkaTemplate<String, String> receiver) {
      receiver.send("unknown", "payload");
    }
  }
}
class Caller {
  static class UnknownSender extends KafkaTemplate<String, String> implements MissingInterface {
    UnknownSender(org.springframework.kafka.core.ProducerFactory<String, String> factory) { super(factory); }
  }
  void publish(UnknownSender receiver) {
    receiver.send("unknown", "payload");
  }
  void unaffected(KafkaTemplate<String, String> receiver) {
    receiver.send("safe", "payload");
  }
}
`,
      ),
    );
    expect(rows.map(([, role, topic]) => [role, topic])).toEqual([
      ["send", "safe"],
    ]);
  });

  test("ジェネリクスや配列の要素型が解決できない送信は確定しない", async () => {
    const rows = await inspect(
      source(
        "UnresolvedArguments.java",
        imports +
          `class UnresolvedArguments {
  void publish(KafkaTemplate<MissingKey, String> unknownKey,
      KafkaTemplate<String, java.util.List<? extends MissingPayload>> unknownElement,
      KafkaTemplate<String, MissingPayload[]> unknownArray,
      KafkaTemplate<String, Object> known, MissingPayload[] array) {
    unknownKey.send("missing-key", "value");
    unknownElement.send("missing-type-argument", null);
    unknownArray.send("missing-array-type", array);
    known.send("missing-array-value", array);
    known.send("known", "value");
  }
}
`,
      ),
    );
    expect(rows.map(([, role, topic]) => [role, topic])).toEqual([
      ["send", "known"],
    ]);
  });

  test("Unicode エスケープの改行はエディター上の実際の行と区別する", async () => {
    const rows = await inspect(
      source(
        "Unicode.java",
        imports +
          String.raw`class Unicode {\u000a @KafkaListener(topics = "orders") void receive() {} }
`,
      ),
    );
    expect(rows).toEqual([["Unicode.java", "receive", "orders", 3, 47]]);
  });

  test("候補が 2,048 件を超えたソースの結果を表示しない", async () => {
    const sourceText =
      imports +
      "class ManyListeners {\n" +
      Array.from(
        { length: 2_049 },
        (_, index) =>
          `@KafkaListener(topics = "orders") void receive${index}() {}\n`,
      ).join("") +
      "}";
    expect(
      await parseSpringKafkaSources(
        [source("ManyListeners.java", sourceText)],
        new AbortController().signal,
      ),
    ).toEqual({ kind: "tooMany" });
  });

  test("壊れた構文を成功にせず、CRLF・BOM・タブの列を Monaco に合わせる", async () => {
    const result = await parseSpringKafkaSources(
      [source("Broken.java", "class Broken { void broken( }")],
      new AbortController().signal,
    );
    expect(result).toEqual({ kind: "syntax" });

    const rows = await inspect(
      source(
        "Position.java",
        `\ufeffimport ${LISTENER};\r\nclass Position {\r\n\t/* 📦 */ @KafkaListener(topics = "real") void receive() {}\r\n}\r\n`,
      ),
    );
    expect(rows).toEqual([["Position.java", "receive", "real", 3, 35]]);
  });
});
