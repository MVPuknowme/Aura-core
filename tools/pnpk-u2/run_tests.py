"""Produce a stable summary while generating fresh disposable test keys on each run."""
import os
import platform
import re
import subprocess
import sys
import unittest
import cryptography
import lxml.etree as ET
import test_u2
import pnpk as p

os.chdir(p.ROOT)
env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "WINDIR") if k in os.environ}
version = subprocess.check_output(["node","--version"],env=env,text=True).strip()
print("PNPK XML u=2 | synthetic offline conformance")
print("Python",platform.python_version(),"| Node",version,"| lxml",ET.LXML_VERSION,
      "| libxml2",ET.LIBXML_VERSION,"| cryptography",cryptography.__version__,"| SQLite",p.sqlite3.sqlite_version)
print("Aura-Core runtime validator",p.digest(p.read(p.REPO/"scripts"/"validate-pnpk.mjs")))
print("Aura-Core transaction library",p.digest(p.read(p.REPO/"lib"/"pnpk-transaction-preflight.mjs")))
print("Fixed test window [2026-12-23T18:00:00.000Z, 2026-12-23T18:02:00.000Z)")
print("The fresh CLI test uses the local clock. Keys and exchange IDs are disposable.")
print("\nOriginal Aura-Core transaction-preflight tests")
proc = subprocess.run(["node","--test","--test-reporter=tap",str(p.REPO/"tests"/"pnpk-transaction-preflight.test.mjs")],
                      env=env,capture_output=True,text=True,timeout=45)
results = re.findall(r"^ok [0-9]+ - (.+)$",proc.stdout,re.M)
if proc.returncode or len(results)<30 or f"# pass {len(results)}\n" not in proc.stdout or "# skipped 0\n" not in proc.stdout:
    print(proc.stdout,proc.stderr)
    sys.exit(1)
for line in results:
    print("PASS",line)
print("\nXML, signatures, JSON compatibility, freshness, replay and CLI")
suite = unittest.defaultTestLoader.loadTestsFromTestCase(test_u2.Tests)
runner = unittest.TextTestRunner(verbosity=2,stream=sys.stdout)
class Summary(unittest.TextTestResult):
    def addSuccess(self, test):
        unittest.TestResult.addSuccess(self,test)
        self.stream.writeln("PASS "+test._testMethodName[5:])
result = Summary(runner.stream,True,0)
suite.run(result)
result.printErrors()
if not result.wasSuccessful() or result.skipped or result.testsRun < 54:
    sys.exit(1)
print("\nPASS | upstream",len(results),"| u=2",result.testsRun,
      "| total",len(results)+result.testsRun,"| failures 0 | skipped 0")
