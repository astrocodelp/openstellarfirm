package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestOpenedDirectoryKeepsItsIdentity(t *testing.T) {
	path := t.TempDir()
	parent, err := os.OpenRoot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer parent.Close()
	dir, err := child(parent, "notes", true)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()

	// Windows may lock the open directory against renames. On Unix a replacement
	// directory can take its former name; a write must still use the original.
	renamed := parent.Rename("notes", "original")
	if renamed == nil {
		if err := parent.Mkdir("notes", 0700); err != nil {
			t.Fatal(err)
		}
	} else if runtime.GOOS != "windows" {
		t.Fatal(renamed)
	}
	f, err := dir.OpenFile("result", os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	if renamed == nil {
		if _, err := parent.Stat("original/result"); err != nil {
			t.Fatal(err)
		}
		if _, err := parent.Stat("notes/result"); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("replacement directory received file: %v", err)
		}
	}
}

func TestSaveCreatesOnceThroughTheSelectedRoot(t *testing.T) {
	path, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Join("sub", "report")
	// Read from a closed input stream, as when the app saves an empty file.
	empty, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer empty.Close()
	old := os.Stdin
	os.Stdin = empty
	defer func() { os.Stdin = old }()
	if err = run("save", path, name); err != nil {
		t.Fatal(err)
	}
	if err = run("save", path, name); !errors.Is(err, fs.ErrExist) {
		t.Fatalf("expected exclusive create, got %v", err)
	}
}
