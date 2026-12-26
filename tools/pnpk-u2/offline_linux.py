"""Optional Linux-only test launcher. The filter is inherited by all test children."""
import ctypes as c
from pathlib import Path
import os
import sys


def deny_network():
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.restype = c.c_void_p
    lib.seccomp_init.argtypes = [c.c_uint32]
    lib.seccomp_syscall_resolve_name.argtypes = [c.c_char_p]
    lib.seccomp_rule_add.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint]
    lib.seccomp_load.argtypes = [c.c_void_p]
    lib.seccomp_release.argtypes = [c.c_void_p]
    ctx = lib.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("seccomp_init failed")
    try:
        for name in ("socket", "connect", "bind", "listen", "accept", "accept4",
                     "sendto", "sendmsg", "sendmmsg", "io_uring_setup"):
            number = lib.seccomp_syscall_resolve_name(name.encode())
            if number < 0 or lib.seccomp_rule_add(ctx, 0x00050001, number, 0):
                raise RuntimeError("cannot install EPERM rule for " + name)
        if lib.seccomp_load(ctx):
            raise RuntimeError("seccomp_load failed")
    finally:
        lib.seccomp_release(ctx)


if __name__ == "__main__":
    deny_network()
    os.chdir(Path(__file__).resolve().parent)
    print("Linux seccomp active. Socket creation and connection attempts are denied.", flush=True)
    os.execv(sys.executable, [sys.executable, "-B", "run_tests.py"])
