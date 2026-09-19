//go:build !linux

package main

// autoTuneLinuxKernelParameters is a no-op on non-Linux platforms.
func autoTuneLinuxKernelParameters() {}
