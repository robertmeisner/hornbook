// The runtime stays on PATH. Only the Hornbook entry point travels with us.
package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func outside(project os.FileInfo, dir string) bool {
	for {
		info, err := os.Stat(dir)
		if err != nil || os.SameFile(project, info) {
			return false
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return true
		}
		dir = parent
	}
}

func nodePath() (string, error) {
	cwd, err := os.Stat(".")
	if err != nil {
		return "", err
	}
	name := "node"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if !filepath.IsAbs(dir) {
			continue
		}
		// Reject project-local executables even through a PATH directory alias.
		realDir, err := filepath.EvalSymlinks(dir)
		if err != nil || !outside(cwd, realDir) {
			continue
		}
		candidate, err := filepath.EvalSymlinks(filepath.Join(realDir, name))
		if err != nil || !outside(cwd, filepath.Dir(candidate)) {
			continue
		}
		if file, err := exec.LookPath(candidate); err == nil {
			return file, nil
		}
	}
	return "", fmt.Errorf("install Node.js 22+ on an absolute PATH outside the working directory")
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	exe, err = filepath.EvalSymlinks(exe)
	if err != nil {
		return err
	}
	node, err := nodePath()
	if err != nil {
		return err
	}
	entry := filepath.Join(filepath.Dir(exe), "bin", "hb.mjs")
	cmd := exec.Command(node, append([]string{entry}, os.Args[1:]...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		if exit, ok := err.(*exec.ExitError); ok {
			os.Exit(exit.ExitCode())
		}
		return err
	}
	return nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "hb:", err)
		os.Exit(1)
	}
}
