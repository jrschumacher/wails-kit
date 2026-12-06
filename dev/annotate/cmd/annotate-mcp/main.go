// Command annotate-mcp is the MCP server a coding agent starts to read and
// answer the comment threads a developer leaves on a running Wails app in
// dev. It speaks MCP over stdio. List it in the project's .mcp.json:
//
//	{"mcpServers": {"annotate": {"type": "stdio", "command": "go", "args": ["tool", "annotate-mcp"]}}}
//
// It finds the threads the way the app does (dev/annotate.FindDir from the
// working directory) unless -dir says where they are.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"runtime/debug"

	"github.com/jrschumacher/wails-kit/dev/annotate"
	"github.com/jrschumacher/wails-kit/dev/annotate/mcp"
)

func main() {
	dir := flag.String("dir", "", "the threads directory (default: .feedback beside the nearest go.mod)")
	flag.Parse()
	if *dir == "" {
		wd, err := os.Getwd()
		if err != nil {
			fmt.Fprintln(os.Stderr, "annotate-mcp:", err)
			os.Exit(1)
		}
		*dir = annotate.FindDir(wd)
	}
	version := "dev"
	if info, ok := debug.ReadBuildInfo(); ok && info.Main.Version != "" {
		version = info.Main.Version
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	// Logs go to stderr: stdout is the protocol.
	fmt.Fprintf(os.Stderr, "annotate-mcp %s: threads in %s\n", version, *dir)
	server := mcp.NewServer(annotate.NewStore(*dir), mcp.WithVersion(version))
	if err := server.Serve(ctx, os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "annotate-mcp:", err)
		os.Exit(1)
	}
}
