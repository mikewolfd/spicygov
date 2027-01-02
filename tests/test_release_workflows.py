"""Finite workflow-condition probe; no Actions API, upload or deployment."""
from pathlib import Path
import re
import subprocess
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]


class Conditions(unittest.TestCase):
    def test_deploy_condition_and_coverage_modes(self):
        workflow=(ROOT/'.github/workflows/deploy-pages.yml').read_text()
        self.assertIn("if: ${{ github.event_name == 'workflow_dispatch' && !inputs.build_only }}",workflow)
        self.assertIn("github.event_name == 'workflow_dispatch' && !inputs.build_only && 'completed' || 'unavailable'",workflow)
        self.assertIn("--remote-catalog https://data.spicygov.ai/source-catalog/",workflow)
        self.assertNotIn('fetch-source-catalog.py',workflow)
        self.assertNotIn('public/source-catalog',workflow)
        self.assertNotIn('VITE_SOURCE_CATALOG_URL=/source-catalog/manifest.json',workflow)
        self.assertNotIn('.coverage-backend',workflow)
        self.assertNotIn('build-coverage-maps.py',workflow)
        cases=[]
        for event in ('push','schedule','workflow_dispatch'):
            for build in (False,True):
                deploy=event=='workflow_dispatch' and not build
                coverage='completed' if deploy else 'unavailable'
                if event!='workflow_dispatch':
                    self.assertFalse(deploy)
                    self.assertEqual(coverage,'unavailable')
                cases.append((event,build,deploy,coverage))
        self.assertEqual(len(cases),6)

    def test_coverage_data_release_workflow_retired_and_retained_route_remains(self):
        self.assertFalse((ROOT/'.github/workflows/coverage-data-release.yml').exists())
        self.assertTrue((ROOT/'scripts/prepare-coverage-refresh.py').is_file())
        retained=(ROOT/'.github/workflows/pages-retained-artifact.yml').read_text()
        for operation in ('upload_only','deploy_forward','restore_prior'):self.assertIn(operation,retained)
        self.assertIn('preflight --binding',retained)
        self.assertIn('--artifact-tar',retained)
        self.assertNotIn('--artifact-tar-sha256',retained)  # Recheck every member of the final GNU tar.
        self.assertIn('--artifact-tar "$RUNNER_TEMP/pages-standard/artifact.tar"',retained)
        self.assertIn('path: ${{ runner.temp }}/pages-standard/artifact.tar',retained)
        self.assertNotIn('actions/download-artifact',retained)
        self.assertIn('tar --format=gnu --dereference --hard-dereference',retained)
        self.assertIn('--create --file "$RUNNER_TEMP/pages-standard/artifact.tar" .',retained)

    def test_active_workflows_read_no_backend_or_secret_env(self):
        for name in ('deploy-pages.yml','ci.yml','publish-site.yml'):
            workflow=(ROOT/'.github/workflows'/name).read_text()
            self.assertNotIn('mikewolfd/spicy-regs',workflow);self.assertNotIn('SPICYGOV_',workflow)

    def test_publish_site_delegates_to_spicydash_reusable_workflow(self):
        workflow=(ROOT/'.github/workflows/publish-site.yml').read_text()
        self.assertIn('uses: mikewolfd/spicydash/.github/workflows/site.yml@main',workflow)
        self.assertIn('group: github-pages',workflow)
        self.assertIn('cancel-in-progress: false',workflow)
        self.assertIn('workflow_dispatch:',workflow)
        self.assertIn('schedule:',workflow)
        self.assertIn('paths: [.github/workflows/publish-site.yml]',workflow)
        # Reusable Pages workflow requires read contents + pages/id-token OIDC permissions and never writes repo contents.
        self.assertIn('contents: read',workflow)
        self.assertIn('pages: write',workflow)
        self.assertIn('id-token: write',workflow)
        self.assertNotIn('contents: write',workflow)
        self.assertNotIn('packages: write',workflow)
        self.assertNotIn('secrets:',workflow)
        # Post-deploy Cloudflare edge purge runs after Pages deploy, fails closed on API error,
        # and degrades cleanly when the cache-purge token or zone list is unset (e.g. forks).
        self.assertIn('purge-cdn:',workflow)
        self.assertIn('needs: site',workflow)
        self.assertIn("if: github.repository == 'mikewolfd/spicygov'",workflow)
        self.assertIn('secrets.CLOUDFLARE_CACHE_PURGE_TOKEN',workflow)
        self.assertIn('vars.CLOUDFLARE_ZONE_IDS',workflow)
        self.assertIn('purge_cache',workflow)
        self.assertIn('--connect-timeout',workflow)
        self.assertIn('-K -',workflow)

    def test_every_workflow_test_path_exists(self):
        for workflow in sorted((ROOT/'.github/workflows').glob('*.yml')):
            for path in set(re.findall(r'\btests/\w+\.(?:py|mjs)',workflow.read_text())):
                self.assertTrue((ROOT/path).is_file(),workflow.name+' names a missing test: '+path)


if __name__=='__main__':unittest.main()
