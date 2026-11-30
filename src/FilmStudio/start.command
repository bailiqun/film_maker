#!/bin/bash
# 双击启动 FilmStudio 画布
cd "$(dirname "$0")"
port=$(node -p "require('./config.json').port || 5178")
(sleep 1; open "http://localhost:$port") &
node server.js
