package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProjectAlias(t *testing.T) {
	root := t.TempDir()
	project := filepath.Join(root, "Project")
	if err := os.MkdirAll(filepath.Join(project, "bin"), 0755); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(project)
	if err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "project")
	// On case-sensitive volumes give the alternate spelling the same identity.
	if _, err := os.Stat(alias); os.IsNotExist(err) {
		if err := os.Symlink(project, alias); err != nil {
			t.Fatal(err)
		}
	}
	for _, dir := range []string{alias, filepath.Join(alias, "bin")} {
		if outside(info, dir) {
			t.Fatalf("accepted project alias %s", dir)
		}
	}
	if !outside(info, root) {
		t.Fatal("rejected external directory")
	}
}
