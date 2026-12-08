# Gmail Brand Domains

[English](README.md) | 繁體中文

Gmail 將在 2027 年 1 月停用第三方地址的「以這個地址寄送郵件」（Send mail as）。
這個專案讓你繼續在 Gmail 裡工作，同時繼續用自己的網域寄信。

一個 Cloudflare Email Worker 會接收寄到轉寄信箱（`gbd+<身份>@你的網域`）的信，判斷這封信真正要寄給誰，
先寄一封確認信給你，一分鐘後若你沒有取消，就以 `<身份>@你的網域` 寄出。
寄信透過 SendGrid，寄信服務可以替換成其他供應商。

## 使用方式

1. 照平常一樣在 Gmail 撰寫或回覆，但收件者（或副本，不能用密件副本）**只放**轉寄信箱：
   寄到 `gbd+service@brand.example`，就會以 `service@brand.example` 寄出。
   沒有寫 `+身份`（或寫了未設定的身份）時，使用你設定的第一個身份。
2. 決定收件者：
   - **轉寄**（最方便的「全部回覆」）：把要回覆的信轉寄給轉寄信箱，在上方寫你的回覆。
     系統會當成**全部回覆**寄出：原寄件者放在收件者，原信的收件者和副本放在副本，並排除你自己的地址
     （如果原信是你寄的，就改用原信的收件者和副本）。
     對方看到的是一般的回信：主旨的 `Fwd:` 會改成 `Re:`，轉寄區塊會改成引用格式
     （`X 於 … 寫道：` / `On …, X wrote:`）。
   - **回覆**：什麼都不用做。系統會從 Gmail 的引用行讀出原寄件者
     （`林小美 <someone@example.com> 於 2026年12月2日週三 下午1:45寫道：`）。
     Gmail 的引用內容不包含原信的副本名單，需要的話用 `cc:` 行加上，或改用轉寄。
   - **新信，或要指定收件者**：在正文最開頭寫收件者區塊：

     ```
     to: user@example.com
     cc: cc@example.com, cc2@example.com
     bcc: bcc@example.com

     正文…
     ```

     多個地址用 `,`、`;` 或 `、` 分隔。這個區塊必須在最開頭，寄出前會被移除。至少要有一個 `to:`。
3. 你會收到一封主旨開頭為 `[Pending]` 的確認信，裡面有確認頁連結。確認頁會顯示**預覽**，
   也就是收件者實際會看到的樣子（已移除 `to:` 區塊、顯示內嵌圖片、列出附件），
   還有 **Send now**（立即寄出）、**Don't send**（不寄）兩個按鈕和倒數計時，倒數結束就會寄出。
   預覽在沙盒中顯示：不執行任何腳本，也不載入外部圖片（例如引用原信裡的追蹤像素）。

   確認頁上可以像 Gmail 一樣修改收件者：按 × 移除，輸入地址後按 Enter 新增（收件者、副本、密件副本都可以）。
   一開始修改，倒數就會暫停，不會在改到一半時寄出。按 **Save**（儲存）套用變更並重新倒數；
   按 **Discard**（放棄）還原收件者並繼續倒數。暫停中的信不會寄出，直到你儲存、放棄或按 Send now。
4. 如果找不到收件者或寄送失敗，你會收到主旨開頭為 `[Not sent]` 的信。系統不會猜測收件者，也不會寄出。

確認信和錯誤通知會從你使用的寄件身份寄出（例如 `Brand Team <service@brand.example>`）。
你自己的 Gmail 地址和寄件身份永遠不會被當成收件者。

> ⚠️ **請用你的 @gmail.com 地址寄出。** 如果 Gmail 裡還留著你網域的「以這個地址寄送郵件」設定
> （例如透過 SendGrid SMTP 的 `service@brand.example`），Gmail 會改走那個 SMTP 伺服器寄信。
> 這樣的信沒有 Gmail 的簽章，會被**直接忽略**，你也不會收到確認信。
> 回覆寄到該地址的信時，Gmail 會自動選用這個別名。請在撰寫視窗的「寄件者」選單選 `@gmail.com` 地址，
> 或到 Gmail 設定 →「帳戶和匯入」，把「回覆郵件時」設為「一律以預設地址回覆」，並將 `@gmail.com` 設為預設
> （或直接移除這個別名，反正 Gmail 2027 年 1 月就會停用）。

> ⚠️ 不要在 Gmail 的收件者、副本或密件副本留下其他人。Gmail 會直接用你的 Gmail 地址寄給他們。
> 請改用 `cc:` / `bcc:` 行。

附件、內嵌圖片和 HTML 格式都會保留。回信會接在對方原本的對話串裡（保留 `In-Reply-To` / `References`）。

## 安全性

- 只處理設定檔裡列出的寄件者，以信件的 From 地址判斷。其他人的信完全不會得到回應，而且在查詢 DNS 之前就會被丟棄。
  不看 SMTP 的 envelope 寄件者：它沒有簽章，而且用 Gmail「以這個地址寄送郵件」的別名寄出另一個 Gmail 地址時，
  它會是你的主帳號。所以只要列出別名那個地址就好，確認信和錯誤通知都會寄到該地址的收件匣。
- 每封信都必須帶有**寄件者自己網域的有效 DKIM 簽章**（Gmail 用 `d=gmail.com` 簽章）。
  Worker 自己用 WebCrypto 驗證，透過 DNS-over-HTTPS 取得公鑰，
  不信任寄件者可以偽造的 `Authentication-Results` 標頭。
- 只要 Worker 會讀取的標頭（From、To、Cc、Subject、Date、Message-ID、In-Reply-To、References、
  MIME-Version、Content-Type、Content-Transfer-Encoding）或任何有簽章的標頭出現超過一次，該信就會被忽略，
  而且 Message-ID 必須有簽章。否則持有一封已簽章信件副本的人，可以在上面加上新的標頭：
  解析器會讀到新的標頭，簽章卻仍然有效。
- 信件實際投遞的轉寄地址（包含 `+身份`）必須出現在有簽章的 `To` 或 `Cc` 標頭裡，
  而且整封信只能有一個 `To` 和一個 `Cc` 欄位。這可以防止別人把你曾經寄給他的已簽章信件再寄一次，
  或在途中更換寄件身份。每個 `Message-ID` 只會處理一次。
- 超過 20 MB 的信在解析前就會被拒絕。因為這時寄件者還沒驗證，相關通知每位使用者每小時最多寄一封。
- 確認頁連結含有 128 位元的隨機 ID。只有 `POST` 請求能寄出或取消，所以開啟頁面的連結掃描程式不會觸發任何動作。
- 確認頁不能被其他網站嵌入，也只執行自己的腳本；預覽在沙盒中執行，不載入任何外部資源。
- 請妥善保管設定檔，它列出了誰可以寄信。SendGrid API key 只需要給 Mail Send 權限。

## 設定

`config.yaml` 存在 KV（binding `GBD_CONFIG`，key `config.yaml`），
可以在 Cloudflare 後台（Storage & Databases → KV）直接編輯。範例請見 [`config.example.yaml`](config.example.yaml)。

一個部署可以服務多個網域。寄出的網域由你寄去的轉寄地址決定：
如果你的 Gmail 地址在 `example.com` 底下有 `hello` 這個身份，寄到 `gbd+hello@example.com` 就會以 `hello@example.com` 寄出。

| 設定 | 預設值 | 說明 |
| --- | --- | --- |
| `confirmBaseUrl` | （必填） | 這個 Worker 的公開網址（所有網域共用一個確認頁） |
| `delaySeconds` | `60` | 自動寄出前的等待秒數 |
| `timeZone` | `UTC` | 確認信中寄出時間使用的 IANA 時區，例如 `Asia/Taipei` |
| `domains[].domain` | （必填） | 寄件網域 |
| `domains[].bridgeDomain` | 與 `domain` 相同 | 轉寄信箱收信的網域。例如寄到 `gbd+service@relay.example`，再以 `service@brand.example` 寄出 |
| `domains[].bridge` | `gbd` | 轉寄信箱在收信網域上的帳號名稱 |
| `domains[].users[].email` | （必填） | 授權的 Gmail 地址，與信件的 From 地址比對。確認信和錯誤通知寄到這裡 |
| `domains[].users[].identities` | （必填） | 這位使用者在該網域可以使用的身份名稱（或 `{ name, displayName }`），第一個為預設 |

舊的單一網域格式（最上層的 `domain`、`bridge`、`users`）仍然可以使用。
確認信和錯誤通知會從寄出的身份寄出（例如 `Brand Team <service@brand.example>`），
不需要額外的寄件地址；已停用的 `notifyFrom` 設定會被忽略。

Secret：`SENDGRID_API_KEY`，與你在 SendGrid SMTP 使用的 key 相同（需要 Mail Send 權限）。一把 key 可以服務所有網域。

## 部署

```sh
pnpm install
pnpm exec wrangler kv namespace create GBD_CONFIG     # 把回傳的 id 填進 wrangler.jsonc
pnpm exec wrangler r2 bucket create gmail-brand-domains-pending
pnpm exec wrangler secret put SENDGRID_API_KEY
cp config.example.yaml config.yaml                     # 編輯內容
pnpm exec wrangler kv key put --binding GBD_CONFIG config.yaml --path config.yaml --remote
pnpm deploy
```

接著在 Cloudflare 後台，對**設定檔裡的每個收信網域**（必須和 Worker 在同一個 Cloudflare 帳號）：

1. 啟用 **Email Routing**，並在 Email Routing → Settings 開啟 **Subaddressing**（子地址）。
2. 新增路由規則 `<bridge>@<bridgeDomain>`（例如 `gbd@example.com`）→ *Send to a Worker* → `gmail-brand-domains`。
   只有收信網域需要 Email Routing；寄件網域只需要設定 SendGrid。

在 SendGrid 完成每個寄件網域的驗證（Sender Authentication → Domain）。

確認頁只需設定一次：把 `wrangler.jsonc` 裡的自訂網域（`gbd.example.com`）改成和 `confirmBaseUrl` 一致。
可以放在你任何一個網域底下。

之後要新增網域，只要把它加進 KV 裡的 `config.yaml`，再對它重做上面的步驟即可，不需要重新部署。

## 開發

```sh
pnpm test        # 在 Workers runtime 中執行 Vitest
pnpm typecheck
pnpm dev         # 本機執行 Worker；POST 原始郵件到 /cdn-cgi/handler/email 來測試
```

## 新增寄信服務

實作 `MailProvider`（`src/providers/types.ts`），它會收到與服務無關的 `OutgoingMail`。
再從 `src/providers/index.ts` 的 `createProvider` 回傳你的 adapter。

## 授權

[MIT](LICENSE)
