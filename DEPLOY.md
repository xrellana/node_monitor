# Server Monitor - 部署指南

## 本地运行

```bash
npm install
npm run init-db
npm start
```

默认访问地址：`http://localhost:3000`

可选环境变量：

```bash
PORT=8080 npm start
DB_PATH=/data/monitor.db npm run init-db
```

## 使用脚本

```bash
# 前台运行
./deploy.sh local

# 后台运行，日志写入 app.log
./deploy.sh background

# Docker 运行
./deploy.sh docker

# Docker Compose 运行
./deploy.sh docker-compose
```

Windows PowerShell 下可以直接使用 npm 命令；Docker 相关命令也可直接运行。

## Docker

```bash
docker build -t server-monitor .
docker run --rm -p 3000:3000 -v ${PWD}/db:/app/db server-monitor
```

## Docker Compose

```bash
docker compose up --build
```

可通过 `HOST_PORT` 修改宿主机端口：

```bash
HOST_PORT=8080 docker compose up --build
```

## 数据持久化

- 默认数据库：`db/monitor.db`
- 自定义数据库路径：设置 `DB_PATH`
- Docker/Compose：默认挂载本地 `./db` 到容器 `/app/db`

## Agent

Python 和 Go agent 都会在后台定时采样，并通过 `/metrics` 返回最近一次快照。

可选环境变量：

```bash
AGENT_PORT=5000
SAMPLE_INTERVAL_SECONDS=5
```

## API 端点

- `GET /` - 主页面
- `GET /api/servers` - 获取所有服务器
- `POST /api/servers` - 添加服务器
- `DELETE /api/servers/:id` - 删除服务器
- `GET /api/metrics/:serverId` - 获取服务器指标
- `POST /api/metrics/batch` - 批量获取指标
