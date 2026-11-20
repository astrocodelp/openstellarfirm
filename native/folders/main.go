// Folder operations run relative to opened directory handles on Windows and Unix.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

var changed = errors.New("folder changed")

// Only a normal directory whose identity survived the open can become an anchor.
// OpenRoot also confines resolution if the entry changes during the open.
func child(parent *os.Root, name string, create bool) (*os.Root, error) {
	info, err := parent.Lstat(name)
	if create && errors.Is(err, fs.ErrNotExist) {
		if err = parent.Mkdir(name, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		info, err = parent.Lstat(name)
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, changed
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	actual, err := dir.Stat(".")
	if err != nil || !os.SameFile(info, actual) {
		dir.Close()
		return nil, changed
	}
	return dir, nil
}

func walk(dir *os.Root, parts []string, create bool) (*os.Root, error) {
	for _, part := range parts {
		next, err := child(dir, part, create)
		dir.Close()
		if err != nil {
			return nil, err
		}
		dir = next
	}
	return dir, nil
}

func components(path string) []string {
	if path == "" || path == "." {
		return nil
	}
	return strings.Split(path, string(os.PathSeparator))
}

type entry struct {
	Name string `json:"name"`
	Dir  bool   `json:"directory,omitempty"`
	Link bool   `json:"link,omitempty"`
	Size int64  `json:"size"`
}

func run(op, root, path string) error {
	if !filepath.IsAbs(root) || filepath.Clean(root) != root || !filepath.IsLocal(path) || filepath.Clean(path) != path {
		return changed
	}
	// Older macOS grants can use the system's immutable /var, /tmp and /etc aliases.
	if runtime.GOOS == "darwin" {
		first := strings.SplitN(strings.TrimPrefix(root, "/"), "/", 2)[0]
		switch first {
		case "var", "tmp", "etc":
			root = filepath.Join("/private", root)
		}
	}
	volume := filepath.VolumeName(root) + string(os.PathSeparator)
	dir, err := os.OpenRoot(volume)
	if err != nil {
		return err
	}
	dir, err = walk(dir, components(strings.TrimPrefix(root, volume)), false)
	if err != nil {
		return err
	}
	parts := components(path)
	name := "."
	if op != "list" && len(parts) > 0 {
		name = parts[len(parts)-1]
		parts = parts[:len(parts)-1]
	}
	dir, err = walk(dir, parts, op == "save")
	if err != nil {
		return err
	}
	defer dir.Close()
	switch op {
	case "list":
		f, err := dir.Open(".")
		if err != nil {
			return err
		}
		defer f.Close()
		names, err := f.Readdirnames(-1)
		if err != nil {
			return err
		}
		entries := make([]entry, 0, len(names))
		for _, n := range names {
			info, err := dir.Lstat(n)
			if err == nil {
				entries = append(entries, entry{n, info.IsDir(), info.Mode()&fs.ModeSymlink != 0, info.Size()})
			}
		}
		return json.NewEncoder(os.Stdout).Encode(entries)
	case "read":
		info, err := dir.Lstat(name)
		if err != nil {
			return err
		}
		if info.IsDir() {
			return errors.New("directory")
		}
		if !info.Mode().IsRegular() {
			return changed
		}
		f, err := dir.OpenFile(name, os.O_RDONLY|nonblock, 0)
		if err != nil {
			return err
		}
		defer f.Close()
		actual, err := f.Stat()
		if err != nil || !os.SameFile(info, actual) {
			return changed
		}
		const limit = 1024 * 1024
		if actual.Size() > limit {
			return errors.New("large")
		}
		b, err := io.ReadAll(io.LimitReader(f, limit+1))
		if err != nil {
			return err
		}
		if len(b) > limit {
			return errors.New("large")
		}
		_, err = os.Stdout.Write(b)
		return err
	case "save":
		f, err := dir.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = io.Copy(f, os.Stdin)
		closeErr := f.Close()
		if err != nil {
			return err
		}
		return closeErr
	}
	return changed
}
func main() {
	if len(os.Args) != 4 {
		os.Exit(1)
	}
	if err := run(os.Args[1], os.Args[2], os.Args[3]); err != nil {
		code := "unavailable"
		switch {
		case errors.Is(err, fs.ErrExist):
			code = "exists"
		case err.Error() == "large":
			code = "large"
		case err.Error() == "directory":
			code = "directory"
		}
		fmt.Fprint(os.Stderr, code)
		os.Exit(1)
	}
}
