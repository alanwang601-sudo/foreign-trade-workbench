外贸工作台 V6.1.9 - CRM 渲染与缓存修复
日期：2026-10-04

本版修复：
1. CRM 每条客户记录独立渲染隔离。单条记录异常不会导致整张客户表白屏。
2. tags / contacts / productMatches / notes 缺失时自动使用空数组。
3. web.js 加入新版本查询参数，强制浏览器请求新版脚本。
4. Service Worker 缓存版本升级到 ftw-cache-v31-crm-render-isolation-20261004。
5. 页面左上角版本标识改为 V6.1.9 · CRM修复版，便于确认部署是否生效。

数据库未做任何删除、覆盖或恢复操作。
