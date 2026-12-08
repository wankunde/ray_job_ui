# Ray Job Timeline

一个参考 Perfetto Timeline 的本地 Chrome Trace 查看器。页面使用 Tabler
组件体系（图标、按钮、Card、Tabs、Badge、表单与主题变量）配合原生
JavaScript 和 Canvas 实现，Express 只负责本地静态文件服务；上传的 trace
不会离开浏览器。

## 使用

```bash
npm install
RAY_DASHBOARD_BASE_URL=http://ray-dashboard.example.com/ray/cluster-id npm start
```

打开 <http://127.0.0.1:3000>，选择或拖入 Chrome Trace JSON 文件。

`RAY_DASHBOARD_BASE_URL` 指向 Ray Dashboard 的页面根路径。Node 服务会代理
`/api/data/datasets/{job_id}`，前端优先使用返回的
`datasets[].operators[]` 顺序构建 DAG。该变量可省略，此时页面仍可查看
trace，并使用内置 pipeline profile 或 Stage 时间作为 fallback。
GitHub Pages 不上传 Node 服务，固定跳过代理并保持静态演示模式。

### 本地后台启动

UI 和 Ray Dashboard 代理运行在同一个 Node 进程中。先创建本地配置：

```bash
cp .env.example .env.local
```

编辑 `.env.local`，至少把 `RAY_DASHBOARD_BASE_URL` 改成实际 Ray Dashboard
页面根路径，例如：

```dotenv
HOST=127.0.0.1
PORT=3000
RAY_DASHBOARD_BASE_URL=http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390
```

然后启动和停止：

```bash
./start.sh
./stop.sh
```

`start.sh` 会自动检查依赖、端口、PID 和健康状态，后台日志写入
`logs/ray-job-ui.log`，PID 写入 `.ray-job-ui.pid`。如果不配置
`RAY_DASHBOARD_BASE_URL`，页面仍会启动，但代理关闭，DAG 使用静态
profile fallback。

### 从 Ray Job URL 导入

本地代理启用后，页面顶部会显示 Ray Job URL 输入框。必须粘贴完整 URL：

```text
http://ray.bilibili.co/ray/beatsraycluster-7244883-2276390/#/jobs/25000000
```

点击 `Load` 后，Node 服务会并行读取：

- `/api/v0/tasks/timeline?job_id={job_id}`
- `/api/jobs/{job_id}`
- `/api/data/datasets/{job_id}`

Timeline、Schedule 和 DAG 会直接使用该快照渲染，DAG 优先采用 datasets
接口返回的真实 operator 顺序。点击 `Refresh` 会重新拉取完整快照并更新页面，
不会自动高频轮询。完整 timeline 当前约 16 MB，`RAY_TIMELINE_TIMEOUT_MS`
默认是 60 秒。

代理只接受与 `RAY_DASHBOARD_BASE_URL` 相同 Dashboard 路径的完整 Job URL，
避免把本地服务变成任意 URL 代理。GitHub Pages 不显示该输入框，继续使用上传
trace 的静态模式。

支持顶层事件数组和 `{ "traceEvents": [...] }` 两种文件结构。当前 Timeline
会绘制 `X` complete-slice 事件，并读取 `M` 中的 `process_name` 与
`thread_name` 元数据。

## 视图

- **Worker**：按 Node (`pid`) 和 worker thread (`tid`) 展示全部事件。
- **Dataset**：由于当前 trace 没有显式 `dataset_id`，从
  `func_or_class_name` 和 `ReadRange` 分类推导逻辑阶段，分别展示
  `MapBatches(FastStage)`、`MapBatches(SlowStage)` 和 `ReadRange`。
- **DAG**：从当前 trace 的 Stage 和 task lifecycle 动态生成算子图。节点
  展示 Task 数、完成率、事件数、平均耗时、P95、最大耗时和观测时间范围；
  CPU/GPU 使用不同配色，选中算子后高亮上下游并显示 Operator Inspector。
  当前 trace 不含 `operator_id`、`block_id`、`parent_task_id` 或资源类型
  字段。本地 Node 服务优先从 Ray Dashboard
  `/api/data/datasets/{job_id}` 获取真实 operator 顺序；静态部署或接口
  不可用时，匹配已知 Ray Data pipeline profile，再回退到 Stage 首次出现
  顺序。连线仍为候选拓扑，CPU/GPU 归属根据算子名推断，页面会明确标注
  这些证据边界。
- **Schedule**：按 Ray Data Stage 和 Actor 组织调度泳道。进入页面时所有
  Stage 默认折叠，每个 Stage 只显示一条汇总轨道；点击 Stage 左侧箭头后才
  展开 Actor 轨道。展开单个 Actor 后可查看
  `deserialize_arguments`、`execute`、`store_outputs` 等生命周期阶段。
  trace 没有 `block_id` 时只展示 Actor task 顺序，不虚构具体 batch 编号。
  点击顶部 Stage chips 可以多选一个或多个 operator/Stage；点击 `All stages`
  恢复全部轨道。Actor 轨道会随当前时间窗口动态过滤，只显示在所选范围内
  至少有一个事件的 Actor。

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
- 使用 Schedule / Worker / Dataset Tabs 切换聚合视角
- 在 DAG Tab 中使用全局搜索过滤算子，开启 `Incomplete only` 聚焦完成率
  低于 95% 的 Stage；滚轮缩放、拖拽空白处平移，点击 `Fit` 查看完整图
- 在 Schedule Tabs 中点击 Actor 轨道右侧箭头，展开或折叠任务生命周期
- 缩放或拖动时间范围后，Schedule 视图会移除当前窗口内没有活动的
  Actor 轨道；Fit 回完整 trace 后恢复全部 Actor
- `/` 聚焦搜索，`Enter` 缩放到匹配事件，`f` 恢复完整时间范围
- 搜索框聚焦时隐藏摘要统计，失焦后自动恢复
- 点击 worker 右侧按钮隐藏轨道，点击 Node 左侧按钮折叠轨道
- 拖动底部 Overview 选择时间段并自动缩放，单击则移动当前时间窗口
- 上下拖动 Timeline 与 Current Selection 之间的分隔条调整高度，双击恢复默认高度

## 测试

```bash
npm test
```
