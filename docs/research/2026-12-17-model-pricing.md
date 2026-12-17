# Token pricing update, 2026-12-17

For each request, choose the context tier using all input tokens, including cache hits and writes. Bill uncached input, reads, writes and output separately. Codex input includes cached reads, while Claude logs use separate buckets. Reasoning tokens already counted in output are not charged twice.

The following USD rates are per million text tokens.

| Standard API | Input | Cached read | Output | Default cache write |
|---|---:|---:|---:|---:|
| GPT-6.3 Astra, up to 272,000 input | 8 | 0.40 | 40 | 10 |
| GPT-6.3 Astra, over 272,000 input | 16 | 0.80 | 60 | 20 |
| GLM-5.4 and GLM-5.3 | 1.40 | 0.26 | 4.40 | 0 |
| GLM-5.3 FlashX | 0.37 | 0.075 | 1.25 | 0 |
| Claude Sonnet 5 | 2 | 0.20 | 10 | 2.50 |

[OpenAI Standard](https://developers.openai.com/api/docs/pricing.md) lists separate short and long rates. [Z.ai](https://docs.z.ai/guides/overview/pricing) lists free cache storage for a limited time. [BigModel](https://docs.bigmodel.cn/cn/guide/start/pricing) has a separate domestic price schedule. [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) lists 5-minute writes and 1-hour writes separately. Use the explicit 1-hour subset if provided, otherwise assume the default TTL.

## Updating the offline data

Run `npx tsx scripts/update-model-pricing.ts` and `node scripts/update-amax-pricing.mjs` from the repository root. Each accepts a saved JSON response as its first argument for reproducible verification. Review the diff against the above sources and [Google AI Studio](https://aistudio.google.com/docs/pricing), [OpenCode Go](https://opencode.ai/docs/console/go/) and [DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/). Then run `npm test` and `npm run typecheck`.

The USD importer reads selected provider catalogs from [models.dev](https://models.dev/api.json). Native provider entries take precedence over Go entries. The AMAX importer reads [AMAX](https://ai.amaxsmp.com/api/pricing) and keeps the previous rates of retired token models for historical logs. Time-of-day rules and supplemental rates are versioned in the application. DeepSeek peak windows are estimated from UTC weekdays and hours, without the Chinese public holiday exceptions.

OpenCode Zen supplies explicit free offers and reference rates for older Gemini 3 IDs and GPT-5.3 Codex Spark. A Zen reference is not a direct OpenAI price. Volcengine supplies dated regional model IDs. A suffix alone never makes an unknown model free.

For a new pricing rule or alias, update the policy revision in `src/server/pricingVersion.ts`. Catalog and exchange-rate changes invalidate cached monetary totals automatically. Restart an older daemon after replacing the app so it loads the new code.
