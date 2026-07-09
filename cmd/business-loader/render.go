package main

import (
	"regexp"
	"sort"
)

var templateVarRe = regexp.MustCompile(`\$\{([A-Za-z0-9_.-]+)\}`)

func renderString(input string, ctx UserContext) (string, []string) {
	missingSet := map[string]bool{}
	rendered := templateVarRe.ReplaceAllStringFunc(input, func(token string) string {
		matches := templateVarRe.FindStringSubmatch(token)
		if len(matches) != 2 {
			return token
		}
		name := matches[1]
		if value, ok := lookupContextValue(ctx, name); ok {
			return value
		}
		missingSet[name] = true
		return token
	})
	return rendered, sortedKeys(missingSet)
}

func renderMap(input map[string]string, ctx UserContext) (map[string]string, []string) {
	out := make(map[string]string, len(input))
	missingSet := map[string]bool{}
	for key, value := range input {
		rendered, missing := renderString(value, ctx)
		out[key] = rendered
		for _, item := range missing {
			missingSet[item] = true
		}
	}
	return out, sortedKeys(missingSet)
}

func lookupContextValue(ctx UserContext, name string) (string, bool) {
	if ctx.Business != nil {
		if v, ok := ctx.Business[name]; ok {
			return v, true
		}
	}
	if ctx.Control != nil {
		if v, ok := ctx.Control[name]; ok {
			return v, true
		}
	}
	if ctx.CSV != nil {
		if v, ok := ctx.CSV[name]; ok {
			return v, true
		}
	}
	if name == "user" && ctx.User != "" {
		return ctx.User, true
	}
	return "", false
}

func sortedKeys(items map[string]bool) []string {
	if len(items) == 0 {
		return nil
	}
	keys := make([]string, 0, len(items))
	for key := range items {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
