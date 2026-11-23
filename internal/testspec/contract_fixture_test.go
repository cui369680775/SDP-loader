package testspec

import (
	"os"
	"testing"

	"quic-loader/internal/contract"
)

// Deployment hosts are runtime data (environments.json), so the package tests
// must supply their own instead of inheriting compiled-in defaults.
func TestMain(m *testing.M) {
	contract.Configure([]contract.Environment{
		{ID: "103", Host: "10.19.174.103", Port: 60001, WGEndpoint: "10.19.174.103:60002", CPU: "16C", Mem: "31.1 GB"},
		{ID: "104", Host: "10.19.174.104", Port: 60001, WGEndpoint: "10.19.174.104:60002", CPU: "8C", Mem: "15.4 GB"},
		{ID: "27", Host: "10.19.214.27", Port: 60001, WGEndpoint: "10.19.214.27:60002", CPU: "32C", Mem: "62.6 GB"},
	}, []string{"10.19.240.28", "10.19.240.29", "10.19.240.30"})
	os.Exit(m.Run())
}
