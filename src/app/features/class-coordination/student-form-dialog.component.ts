import { Component, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StudentField, StudentInput, StudentRecord } from '../../core/models/class-coordination.model';
import { ClassCoordinationService } from '../../core/services/class-coordination.service';
import { WorkspaceError } from '../../core/services/faculty-workspace.service';
import { BodyPortalDirective } from '../../shared/ui/body-portal.directive';
import { IconComponent } from '../../shared/ui/icon.component';

interface FieldDef { field: StudentField; label: string; required?: boolean; type?: string; wide?: boolean; }

const GROUPS: { title: string; fields: FieldDef[] }[] = [
  {
    title: 'Student',
    fields: [
      { field: 'firstName', label: 'First name', required: true },
      { field: 'lastName', label: 'Last name', required: true },
      { field: 'rollNumber', label: 'Roll number', required: true },
      { field: 'prn', label: 'PRN number', required: true },
      { field: 'email', label: 'Email', required: true, type: 'email' },
      { field: 'phone', label: 'Contact number', required: true, type: 'tel' },
    ],
  },
  {
    title: 'Parents',
    fields: [
      { field: 'motherName', label: 'Mother’s name' },
      { field: 'motherPhone', label: 'Mother’s phone number', type: 'tel' },
      { field: 'fatherName', label: 'Father’s name' },
      { field: 'fatherPhone', label: 'Father’s phone number', type: 'tel' },
    ],
  },
  {
    title: 'Address',
    fields: [
      { field: 'permanentAddress', label: 'Permanent address', wide: true },
      { field: 'homeTown', label: 'Home town' },
    ],
  },
];

/** Add, edit or view one student. The server decides what's wrong and returns it on the record. */
@Component({
  selector: 'app-student-form-dialog',
  standalone: true,
  imports: [FormsModule, IconComponent, BodyPortalDirective],
  template: `
    <div class="modal-backdrop" appBodyPortal (click)="saving() || closed.emit()">
      <form class="modal flex max-h-[92vh] max-w-2xl flex-col" role="dialog" aria-modal="true" aria-labelledby="sf-title" (click)="$event.stopPropagation()" (ngSubmit)="save()">
        <div class="flex items-start justify-between gap-4 border-b border-line px-6 py-5">
          <h3 id="sf-title" class="font-serif text-2xl font-light text-ink">{{ readOnly() ? student()?.fullName : student() ? 'Edit student' : 'Add a student' }}</h3>
          <button type="button" class="btn btn-ghost btn-icon" [disabled]="saving()" (click)="closed.emit()" aria-label="Close" title="Close"><app-icon name="close" class="h-5 w-5" /></button>
        </div>
        <div class="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
          @for (g of groups; track g.title) {
            <fieldset>
              <legend class="text-[13px] font-semibold text-ink-soft">{{ g.title }}</legend>
              <div class="mt-3 grid gap-4 sm:grid-cols-2">
                @for (f of g.fields; track f.field) {
                  <div class="field" [class.sm:col-span-2]="f.wide">
                    <label class="field-label" [for]="'sf-' + f.field">{{ f.label }}@if (f.required) { <span class="text-gap" aria-hidden="true"> *</span> }</label>
                    <input [id]="'sf-' + f.field" class="field-input" [class.field-invalid]="errorOf(f.field)" [type]="f.type ?? 'text'" [name]="f.field"
                           [disabled]="readOnly()" [required]="!!f.required" [(ngModel)]="values[f.field]" [attr.aria-describedby]="messageOf(f.field) ? 'sf-msg-' + f.field : null" />
                    @if (messageOf(f.field); as m) {
                      <p [id]="'sf-msg-' + f.field" [class]="errorOf(f.field) ? 'field-error' : 'field-help'">{{ m }}</p>
                    }
                  </div>
                }
              </div>
            </fieldset>
          }
          @if (error()) {
            <div class="alert alert-error" role="alert"><app-icon name="alert" class="mt-0.5 h-4 w-4" /><p>{{ error() }}</p></div>
          }
        </div>
        <div class="flex justify-end gap-2 border-t border-line px-6 py-4">
          @if (readOnly()) {
            <button type="button" class="btn btn-primary" (click)="closed.emit()">Close</button>
          } @else {
            <button type="button" class="btn btn-ghost" [disabled]="saving()" (click)="closed.emit()">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="saving()">
              @if (saving()) { <span class="spinner"></span> Saving… } @else { {{ student() ? 'Save changes' : 'Add student' }} }
            </button>
          }
        </div>
      </form>
    </div>
  `,
})
export class StudentFormDialogComponent implements OnInit {
  private readonly api = inject(ClassCoordinationService);

  readonly classRecordId = input.required<string>();
  readonly student = input<StudentRecord | null>(null);
  readonly readOnly = input(false);
  readonly saved = output<StudentRecord>();
  readonly closed = output<void>();

  readonly groups = GROUPS;
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  values: StudentInput = {
    firstName: '', lastName: '', rollNumber: '', email: '', phone: '', motherName: '', fatherName: '',
    motherPhone: '', fatherPhone: '', prn: '', permanentAddress: '', homeTown: '',
  };

  ngOnInit(): void {
    const s = this.student();
    if (s) for (const g of GROUPS) for (const f of g.fields) this.values[f.field] = s[f.field];
  }

  errorOf(field: StudentField): boolean {
    return !!this.student()?.issues.some(i => i.field === field && i.severity === 'ERROR');
  }

  messageOf(field: StudentField): string | undefined {
    return this.student()?.issues.find(i => i.field === field)?.message;
  }

  save(): void {
    const s = this.student();
    this.saving.set(true);
    this.error.set(null);
    const call = s ? this.api.updateStudent(this.classRecordId(), s.studentId, this.values) : this.api.addStudent(this.classRecordId(), this.values);
    call.subscribe({
      next: r => { this.saving.set(false); this.saved.emit(r); },
      error: (e: WorkspaceError) => { this.saving.set(false); this.error.set(e.message); },
    });
  }
}
