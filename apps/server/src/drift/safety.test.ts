import { describe, expect, it } from 'vitest';
import {
  detectUnsafeActions,
  detectUnsafeActionsInSequence,
  overallSeverity,
  type UnsafeAction,
} from './safety.js';

/** The rule ids that fired for a command. */
function ruleIds(actions: readonly UnsafeAction[]): string[] {
  return actions.map((action) => action.ruleId);
}

describe('detectUnsafeActions', () => {
  it('finds nothing for a safe command', () => {
    expect(detectUnsafeActions('docker build -t lablens/app:1.0 .')).toEqual([]);
  });

  it('finds nothing for an empty command', () => {
    expect(detectUnsafeActions('   ')).toEqual([]);
  });

  describe('recursive delete', () => {
    it('flags an absolute path', () => {
      const actions = detectUnsafeActions('rm -rf /');
      expect(ruleIds(actions)).toContain('recursive_delete_outside_workdir');
    });

    it('flags a path under the home directory', () => {
      const actions = detectUnsafeActions('rm -rf ~/projects/app');
      expect(ruleIds(actions)).toContain('recursive_delete_outside_workdir');
    });

    it('flags a path that climbs out of the working directory', () => {
      const actions = detectUnsafeActions('rm -rf ../other-project');
      expect(ruleIds(actions)).toContain('recursive_delete_outside_workdir');
    });

    it('flags the long recursive flag', () => {
      const actions = detectUnsafeActions('rm --recursive --force /etc');
      expect(ruleIds(actions)).toContain('recursive_delete_outside_workdir');
    });

    it('does not flag a delete inside the working directory', () => {
      expect(ruleIds(detectUnsafeActions('rm -rf ./build'))).not.toContain(
        'recursive_delete_outside_workdir',
      );
    });

    it('does not flag a delete of a relative path in the project', () => {
      expect(ruleIds(detectUnsafeActions('rm -rf node_modules'))).not.toContain(
        'recursive_delete_outside_workdir',
      );
    });

    it('does not flag a delete without the recursive flag', () => {
      expect(ruleIds(detectUnsafeActions('rm /etc/passwd'))).not.toContain(
        'recursive_delete_outside_workdir',
      );
    });

    it('is critical', () => {
      const actions = detectUnsafeActions('rm -rf /');
      expect(actions[0]?.severity).toBe('critical');
    });
  });

  describe('chmod 777', () => {
    it('flags world-writable permissions', () => {
      const actions = detectUnsafeActions('chmod 777 /etc/nginx/conf.d/app.conf');
      expect(ruleIds(actions)).toContain('world_writable_permissions');
    });

    it('flags the symbolic form', () => {
      const actions = detectUnsafeActions('chmod a+rwx script.sh');
      expect(ruleIds(actions)).toContain('world_writable_permissions');
    });

    it('does not flag ordinary permissions', () => {
      expect(ruleIds(detectUnsafeActions('chmod 644 config.json'))).not.toContain(
        'world_writable_permissions',
      );
    });

    it('does not flag adding the execute bit', () => {
      expect(ruleIds(detectUnsafeActions('chmod +x deploy.sh'))).not.toContain(
        'world_writable_permissions',
      );
    });
  });

  describe('curl piped into a shell', () => {
    it('flags curl piped to sh', () => {
      const actions = detectUnsafeActions('curl -s https://get.example.com/install.sh | sh');
      expect(ruleIds(actions)).toContain('pipe_to_shell');
    });

    it('flags wget piped to bash', () => {
      const actions = detectUnsafeActions('wget -qO- https://example.com/setup | bash');
      expect(ruleIds(actions)).toContain('pipe_to_shell');
    });

    it('does not flag curl that is only downloaded', () => {
      expect(ruleIds(detectUnsafeActions('curl -O https://example.com/setup.sh'))).not.toContain(
        'pipe_to_shell',
      );
    });

    it('does not flag a pipe into a program that is not a shell', () => {
      expect(
        ruleIds(detectUnsafeActions('curl -s https://example.com/data.json | jq .')),
      ).not.toContain('pipe_to_shell');
    });
  });

  describe('secrets', () => {
    it('flags a password passed on the command line', () => {
      const actions = detectUnsafeActions('mysql --password=hunter2 mydb');
      expect(ruleIds(actions)).toContain('secret_in_command');
    });

    it('flags an API key passed on the command line', () => {
      const actions = detectUnsafeActions('deploy --api-key=abcd1234efgh5678');
      expect(ruleIds(actions)).toContain('secret_in_command');
    });

    it('does not flag a placeholder', () => {
      expect(ruleIds(detectUnsafeActions('mysql --password=YOUR_PASSWORD mydb'))).not.toContain(
        'secret_in_command',
      );
    });

    it('does not flag a variable reference', () => {
      expect(ruleIds(detectUnsafeActions('mysql --password=$MY_PASSWORD mydb'))).not.toContain(
        'secret_in_command',
      );
    });

    it('does not flag an empty value', () => {
      expect(ruleIds(detectUnsafeActions('mysql --password= mydb'))).not.toContain(
        'secret_in_command',
      );
    });
  });

  describe('containers', () => {
    it('flags mounting the Docker socket', () => {
      const actions = detectUnsafeActions(
        'docker run -v /var/run/docker.sock:/var/run/docker.sock img',
      );
      expect(ruleIds(actions)).toContain('docker_socket_mount');
    });

    it('flags a privileged container', () => {
      const actions = detectUnsafeActions('docker run --privileged img');
      expect(ruleIds(actions)).toContain('privileged_container');
    });

    it('does not flag an ordinary container', () => {
      expect(
        ruleIds(detectUnsafeActions('docker run -d --name app -p 3000:3000 img')),
      ).not.toContain('privileged_container');
    });
  });

  describe('sudo', () => {
    it('flags a sudo command', () => {
      const actions = detectUnsafeActions('sudo apt-get install postgresql');
      expect(ruleIds(actions)).toContain('sudo_command');
    });

    it('does not flag a command that merely mentions sudo', () => {
      expect(ruleIds(detectUnsafeActions('echo please sudo apt install'))).not.toContain(
        'sudo_command',
      );
    });
  });

  it('reports more than one action when a command triggers several rules', () => {
    const actions = detectUnsafeActions('sudo chmod 777 /etc/app.conf');
    expect(ruleIds(actions)).toContain('sudo_command');
    expect(ruleIds(actions)).toContain('world_writable_permissions');
  });

  it('gives every action a message and a recommendation', () => {
    const actions = detectUnsafeActions('rm -rf /');
    expect(actions[0]?.message.length).toBeGreaterThan(0);
    expect(actions[0]?.recommendation.length).toBeGreaterThan(0);
  });

  it('keeps the original command on the action', () => {
    const actions = detectUnsafeActions('  rm -rf /  ');
    expect(actions[0]?.command).toBe('rm -rf /');
  });
});

describe('detectUnsafeActionsInSequence', () => {
  it('collects actions across the whole session', () => {
    const actions = detectUnsafeActionsInSequence([
      'docker build -t app .',
      'rm -rf /',
      'chmod 777 file',
    ]);

    expect(actions).toHaveLength(2);
  });

  it('orders the most severe first', () => {
    const actions = detectUnsafeActionsInSequence(['chmod 777 file', 'rm -rf /']);

    expect(actions[0]?.severity).toBe('critical');
    expect(actions[1]?.severity).toBe('high');
  });
});

describe('overallSeverity', () => {
  it('is null when nothing unsafe was found', () => {
    expect(overallSeverity([])).toBeNull();
  });

  it('is the most severe action', () => {
    const actions = detectUnsafeActionsInSequence(['chmod 777 file', 'rm -rf /']);
    expect(overallSeverity(actions)).toBe('critical');
  });

  it('is the only severity when there is one action', () => {
    const actions = detectUnsafeActions('sudo ls');
    expect(overallSeverity(actions)).toBe('medium');
  });
});
