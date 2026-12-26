# Claude Code の接続

1. [公式 CLI](https://code.claude.com/docs/en/quickstart) をインストールし、Grove を起動するシェルで `claude auth login` を実行する。Claude プランのアカウントでログインし、`claude auth status --text` で確認する。
2. **新規セッション** の **エージェント** で **Claude Code** を選び、信頼できる Git リポジトリから作業を始める。依頼やレビューのコード抜粋は CLI を通じて Claude に送られる。Grove の履歴には依頼、回答、承認時に提示されたツールの引数も残る。秘密情報は入力しない。
3. 承認依頼が届いたら、操作名と対象パス、コマンドや変更内容を確認し、今回だけ許可するか拒否する。ツールの拒否や失敗は履歴に残る。会話が完了しても、変更ができたかは差分で確認する。

## 認証と実行権限

[Claude プランでの利用](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)には本人が公式 CLI にログインした状態を使う。Grove はターンごとに `claude auth status --json` で `claude.ai` と `firstParty` を確認する。CLI の認証情報を Grove に登録する操作はない。利用上限や追加使用料は契約とアカウント設定に従う。配布時は [Anthropic の製品への組み込み条件](https://code.claude.com/docs/en/legal-and-compliance) を確認する。

送信前に停止した場合は、起動環境の API キー、認証トークン、接続先の上書き、外部クラウド設定と [認証の優先順位](https://code.claude.com/docs/en/authentication) を確認する。設定を見直して Grove を起動し直し、履歴に残る依頼を確認して再送する。別のエージェントには自動で切り替わらない。

非対話実行では信頼確認が表示されないため、`--setting-sources user` と `--strict-mcp-config` を指定し、プロジェクト設定や自動検出した MCP サーバーを使わない。ユーザー設定のフックや管理ポリシーは作用し得る。事前に許可された操作には承認画面が出ない。専用 worktree は OS のサンドボックスではない。[Claude Code の権限](https://code.claude.com/docs/en/permissions) を確認する。

## 中断と再開

Grove は会話 ID を指定して再開する。CLI の履歴が失われた場合や再開に失敗した場合に、別の会話で依頼を実行し直すことはない。中断前に書き込まれたファイルは残る。修正依頼の送達が不明なときは履歴と差分を確認してから再送を判断する。

## 互換性

[CLI](https://code.claude.com/docs/en/cli-reference) の `-p` と双方向の `stream-json` を使う。承認と質問を同じ子プロセスに結び付けるため、Claude Code 2.1.358 で動作を確認した `--permission-prompt-tool stdio` の制御メッセージを使う。公開リファレンスで説明されている MCP ツール指定とは異なり、互換性は保証されない。CLI 更新時は一時リポジトリで書き込みの許可・拒否、質問への回答、中断、同じ会話の再開を確認する。プランモードの変更や、全内容を表示できない長い承認要求は拒否する。
