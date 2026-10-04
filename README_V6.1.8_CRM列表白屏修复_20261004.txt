外贸工作台 V6.1.8 CRM 列表白屏修复版
日期：2026-10-04

本次问题：
- 客户管理页顶部客户数量、筛选栏仍正常显示，但客户列表主体为空。
- Supabase 数据未丢失；检查时 customers 表实际仍有 155 条业务客户记录。

确认根因：
- CRM 渲染代码在“channel 有值但 tags 字段缺失”时，仍会执行 c.tags.map(...)
- 例如 TRODO 记录 channel="LinkedIn / Email"，但当时没有 tags 字段，会触发 JS 异常，导致整张客户表停止渲染。

本次修复：
1. 新增 safeArray / safeTrim / normalizeCustomerForView 容错层。
2. CRM 筛选兼容 tags、contacts 等字段缺失/类型异常。
3. CRM 表格逐条展示前统一做视图级规范化。
4. channel 存在而 tags 缺失时不再报错。
5. productMatches、notes 等常用数组字段缺失时自动按空数组处理。
6. 不修改 Supabase 客户数据，不覆盖现有数据库。

验证：
- web.js 已通过 node --check JavaScript 语法检查。
