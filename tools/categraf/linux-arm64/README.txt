Offline Categraf release asset for SDP packaging

Required file:
  categraf-v0.5.17-linux-arm64.tar.gz

Expected SHA-256:
  3c89456043221020b99e418453e6a287e6e19d507cfa5d9fd84bd741cfb2a08e

The release build copies this archive into the Linux Agent bundle and verifies
the checksum. Manager selects it only for arm64/aarch64 Agents and never
downloads Categraf from GitHub at runtime.
