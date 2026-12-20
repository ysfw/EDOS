import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './login.component.html',
  styleUrl: './login.component.css',
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);

  email = '';
  password = '';
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  submit(): void {
    const trimmedEmail = this.email.trim();
    if (!trimmedEmail || !this.password) {
      this.error.set('Enter your admin email and password.');
      return;
    }

    this.loading.set(true);
    this.error.set(null);

    this.auth.login(trimmedEmail, this.password).subscribe({
      next: () => {
        this.loading.set(false);
        void this.router.navigate(['/dashboard']);
      },
      error: (err: unknown) => {
        this.loading.set(false);
        if (err instanceof HttpErrorResponse) {
          const msg = (err.error as { error?: string } | null)?.error;
          this.error.set(msg || 'Invalid email or password.');
        } else if (err instanceof Error) {
          this.error.set(err.message);
        } else {
          this.error.set('Sign-in failed. Check server availability.');
        }
      },
    });
  }
}
