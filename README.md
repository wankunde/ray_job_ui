# Ray Job Timeline

一个参考 Perfetto Timeline 的本地 Chrome Trace 查看器。页面使用 Tabler
组件体系（图标、按钮、Card、Tabs、Badge、表单与主题变量）配合原生
JavaScript 和 Canvas 实现，Express 只负责本地静态文件服务；上传的 trace
不会离开浏览器。

## 使用

```bash
npm install
npm start
```

打开 <http://127.0.0.1:3000>，选择或拖入 Chrome Trace JSON 文件。

支持顶层事件数组和 `{ "traceEvents": [...] }` 两种文件结构。当前 Timeline
会绘制 `X` complete-slice 事件，并读取 `M` 中的 `process_name` 与
`thread_name` 元数据。

## 视图

- **Worker**：按 Node (`pid`) 和 worker thread (`tid`) 展示全部事件。
- **Actor**：按 `args.actor_id` 聚合。同一 Actor 的任务生命周期放在同一轨道；
  没有 `actor_id` 的 Ray Data map task 会进入 “No actor_id” 轨道。
- **Dataset**：由于当前 trace 没有显式 `dataset_id`，从
  `func_or_class_name` 和 `ReadRange` 分类推导逻辑阶段，分别展示
  `MapBatches(FastStage)`、`MapBatches(SlowStage)` 和 `ReadRange`。
- **Schedule**：按 Ray Data Stage 和 Actor 组织调度泳道。进入页面时所有
  Stage 默认折叠，每个 Stage 只显示一条汇总轨道；点击 Stage 左侧箭头后才
  展开 Actor 轨道。展开单个 Actor 后可查看
  `deserialize_arguments`、`execute`、`store_outputs` 等生命周期阶段。
  trace 没有 `block_id` 时只展示 Actor task 顺序，不虚构具体 batch 编号。
  点击顶部 Stage chips 可以多选一个或多个 operator/Stage；点击 `All stages`
  恢复全部轨道。

无 Actor 的 `_map_task` 会先按 `task_id` 聚合，再从 task envelope 的 category
区分 `ReadRange`、`Project`、`StreamingRepartition`、`SinkWrite` 等阶段。
Canvas 和左侧轨道标签都使用纵向虚拟化，只渲染当前可视区，适合数千条
Worker/Actor 轨道和数万条事件的大型 trace。

## 交互

- 滚轮上下浏览轨道，拖拽平移时间轴
- 使用 `+` / `-`、Range zoom、Overview 或双击事件缩放时间范围
- 开启 Range zoom 后拖选时间段，快速放大该区间
- 双击事件放大到对应时间范围
- 点击事件后才显示 Current Selection，查看 Node、worker、时间及完整 args；
  点击详情区关闭按钮或按 `Esc` 收起
- 使用 Worker / Actor / Dataset / Schedule Tabs 切换聚合视角
- 在 Schedule Tabs 中点击 Actor 轨道右侧箭头，展开或折叠任务生命周期
- `/` 聚焦搜索，`Enter` 缩放到匹配事件，`f` 恢复完整时间范围
- 搜索框聚焦时隐藏摘要统计，失焦后自动恢复
- 点击 worker 右侧按钮隐藏轨道，点击 Node 左侧按钮折叠轨道
- 拖动底部 Overview 选择时间段并自动缩放，单击则移动当前时间窗口
- 上下拖动 Timeline 与 Current Selection 之间的分隔条调整高度，双击恢复默认高度

## 测试

```bash
npm test
```
