"use client";

import { useState } from "react";
import { updateContactDetails } from "@/app/admin/actions";
import { PhoneField } from "@/components/apply/phone-field";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { phoneForEditing } from "@/lib/contact-details";

export function ContactEditForm({
  applicationId,
  parentName,
  phone,
  email,
  student,
  sendsLink,
  enrolled,
}: {
  applicationId: string;
  parentName: string;
  phone: string | null;
  email: string | null;
  // Father's and mother's details live on the student record, which only
  // exists once the parent has filled in the remaining details.
  student: {
    fatherName: string | null;
    fatherPhone: string | null;
    motherName: string | null;
    motherPhone: string | null;
  } | null;
  sendsLink: boolean;
  enrolled: boolean;
}) {
  const [editing, setEditing] = useState(false);

  if (!editing) {
    return (
      <Button type="button" size="sm" variant="outline" className="print:hidden" onClick={() => setEditing(true)}>
        Edit contact details
      </Button>
    );
  }

  return (
    <form
      action={updateContactDetails}
      className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 p-3 print:hidden"
    >
      <input type="hidden" name="application_id" value={applicationId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="contact_parent_name" className="text-xs">Parent&apos;s name</Label>
          <Input id="contact_parent_name" name="parent_name" defaultValue={parentName} required minLength={2} maxLength={120} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="contact_email" className="text-xs">Email</Label>
          <Input id="contact_email" name="email" type="email" defaultValue={email ?? ""} required={enrolled} />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="contact_phone" className="text-xs">WhatsApp / phone</Label>
          <PhoneField id="contact_phone" name="phone" defaultValue={phoneForEditing(phone)} required />
        </div>
        {student && (
          <>
            <div className="space-y-1">
              <Label htmlFor="contact_father_name" className="text-xs">Father&apos;s name</Label>
              <Input id="contact_father_name" name="father_name" defaultValue={student.fatherName ?? ""} maxLength={120} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="contact_father_phone" className="text-xs">Father&apos;s contact</Label>
              <PhoneField id="contact_father_phone" name="father_phone" defaultValue={phoneForEditing(student.fatherPhone)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="contact_mother_name" className="text-xs">Mother&apos;s name</Label>
              <Input id="contact_mother_name" name="mother_name" defaultValue={student.motherName ?? ""} maxLength={120} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="contact_mother_phone" className="text-xs">Mother&apos;s contact</Label>
              <PhoneField id="contact_mother_phone" name="mother_phone" defaultValue={phoneForEditing(student.motherPhone)} />
            </div>
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Messages to the parent go to this WhatsApp number and email from now on.
        {sendsLink && " There's no number on file yet, so saving also sends the parent their admission link."}
        {enrolled && " Already enrolled: Broadway and the Google Sheet keep the old details, so change them there too."}
      </p>
      <div className="flex items-center gap-2">
        <SubmitButton size="sm" pendingText="Saving…">Save</SubmitButton>
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
