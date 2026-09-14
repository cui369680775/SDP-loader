Offline Categraf release asset for SDP packaging

Required file:
  categraf-v0.5.17-linux-amd64.tar.gz

Expected SHA-256:
  012513eacc702359ab51352c96e2280be87b1fabe97b9a8ddd30f8b97ce0af03

The release build copies this archive into the Linux Agent bundle and verifies
the checksum. Manager deployment only uses that bundled file; it never
downloads Categraf from GitHub at runtime.
