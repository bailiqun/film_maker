import argparse
import os
from pathlib import Path

import uvicorn
from dotenv import load_dotenv


def main() -> None:
    runtime = Path(__file__).resolve().parents[2] / ".runtime" / "mcp"
    load_dotenv(Path(__file__).with_name(".env"))
    os.environ.setdefault("MOVIE_MCP_DATA_DIR", str(runtime))
    parser = argparse.ArgumentParser(description="Start the local Movie MCP service")
    parser.add_argument("--host", default="127.0.0.1", help="Address to listen on")
    parser.add_argument("--port", type=int, default=6667)
    args = parser.parse_args()
    uvicorn.run("mcp.server:app", host=args.host, port=args.port)


if __name__ == "__main__":
    main()
