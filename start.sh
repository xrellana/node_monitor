#!/bin/bash
set -e
npm install
npm run init-db
npm start > app.log 2>&1 &
echo "应用已启动，PID: $!"
echo "日志: app.log"
